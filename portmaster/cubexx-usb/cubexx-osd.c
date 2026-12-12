/*
 * cubexx-osd - system-wide pop-up for the RG CubeXX (Allwinner H700, sunxi disp2).
 *
 * Draws a toast on its own display-engine layer (channel 2, above the
 * framebuffer layer), so it shows over EmulationStation and over any game or
 * port, without touching the running app. The layer is removed afterwards.
 *
 *   cubexx-osd [-i icon] [-t ms] "message"
 *     icon: charge | usb | midi | none      (default none)
 *     ms:   how long to show it              (default 3000)
 *
 * A new pop-up replaces one that is still showing.
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/file.h>
#include <time.h>
#include <math.h>

typedef uint32_t u32; typedef uint64_t u64; typedef uint8_t u8;
typedef int32_t s32; typedef int64_t s64; typedef uint16_t u16;
#include "sunxi_display2.h"

#define STB_TRUETYPE_IMPLEMENTATION
#define STBTT_STATIC
#include "stb_truetype.h"

#include "font_text.h"   /* inter_semibold.ttf */
#include "font_icons.h"  /* MaterialCommunityIcons.ttf */

/* ---- ION (Android ION, kernel 4.9 legacy ABI) ---- */
struct ion_allocation_data { size_t len, align; unsigned int heap_id_mask, flags; int handle; };
struct ion_fd_data { int handle, fd; };
struct ion_handle_data { int handle; };
#define ION_IOC_MAGIC 'I'
#define ION_IOC_ALLOC _IOWR(ION_IOC_MAGIC, 0, struct ion_allocation_data)
#define ION_IOC_FREE  _IOWR(ION_IOC_MAGIC, 1, struct ion_handle_data)
#define ION_IOC_MAP   _IOWR(ION_IOC_MAGIC, 2, struct ion_fd_data)
#define ION_HEAP_DMA_MASK (1u << 4)   /* "cma" heap */

#define SCREEN_W 720
#define SCREEN_H 720
static int OSD_CH = 2, OSD_LYR = 0, OSD_Z = 2;
#define LOCK     "/tmp/cubexx-osd.lock"
#define PIDF     "/tmp/cubexx-osd.pid"

static int dispfd = -1;
static volatile sig_atomic_t stop;
static void on_sig(int s) { (void)s; stop = 1; }

static int layer_set(struct disp_layer_config2 *c) {
	static unsigned char buf[1024];          /* padding in case the kernel struct is larger */
	memset(buf, 0, sizeof buf);
	memcpy(buf, c, sizeof *c);
	unsigned long a[4] = { 0, (unsigned long)buf, 1, 0 };
	return ioctl(dispfd, DISP_LAYER_SET_CONFIG2, a);
}
static void layer_off(void) {
	struct disp_layer_config2 c;
	memset(&c, 0, sizeof c);
	c.channel = OSD_CH; c.layer_id = OSD_LYR; c.enable = false;
	layer_set(&c);
}

/* ---- drawing into a BGRA (ARGB8888 little-endian) buffer, straight alpha ---- */
static uint32_t *px; static int BW, BH;

static void blend(int x, int y, uint32_t rgb, int a) {
	if (x < 0 || y < 0 || x >= BW || y >= BH || a <= 0) return;
	uint32_t d = px[y * BW + x];
	int da = d >> 24, dr = (d >> 16) & 255, dg = (d >> 8) & 255, db = d & 255;
	int sr = (rgb >> 16) & 255, sg = (rgb >> 8) & 255, sb = rgb & 255;
	int oa = a + da * (255 - a) / 255;
	if (oa == 0) return;
	int r = (sr * a + dr * da * (255 - a) / 255) / oa;
	int g = (sg * a + dg * da * (255 - a) / 255) / oa;
	int b = (sb * a + db * da * (255 - a) / 255) / oa;
	px[y * BW + x] = (uint32_t)oa << 24 | r << 16 | g << 8 | b;
}

static void round_rect(int x0, int y0, int w, int h, float rad, uint32_t rgb, int alpha) {
	for (int y = y0; y < y0 + h; y++)
		for (int x = x0; x < x0 + w; x++) {
			float fx = x + 0.5f, fy = y + 0.5f, dx = 0, dy = 0;
			if (fx < x0 + rad) dx = x0 + rad - fx; else if (fx > x0 + w - rad) dx = fx - (x0 + w - rad);
			if (fy < y0 + rad) dy = y0 + rad - fy; else if (fy > y0 + h - rad) dy = fy - (y0 + h - rad);
			float d = sqrtf(dx * dx + dy * dy) - rad;    /* <0 inside */
			float cov = d < -0.5f ? 1 : d > 0.5f ? 0 : 0.5f - d;
			if (cov > 0) blend(x, y, rgb, (int)(alpha * cov));
		}
}

typedef struct { stbtt_fontinfo f; float scale; int ascent; } Font;
static void font_init(Font *ft, const unsigned char *data, float px_h) {
	stbtt_InitFont(&ft->f, data, stbtt_GetFontOffsetForIndex(data, 0));
	ft->scale = stbtt_ScaleForPixelHeight(&ft->f, px_h);
	int a, d, l; stbtt_GetFontVMetrics(&ft->f, &a, &d, &l);
	ft->ascent = (int)(a * ft->scale);
}
/* decode one UTF-8 code point */
static const char *utf8(const char *s, int *cp) {
	unsigned char c = *s;
	if (c < 0x80) { *cp = c; return s + 1; }
	if ((c >> 5) == 6 && s[1]) { *cp = (c & 31) << 6 | (s[1] & 63); return s + 2; }
	if ((c >> 4) == 14 && s[1] && s[2]) { *cp = (c & 15) << 12 | (s[1] & 63) << 6 | (s[2] & 63); return s + 3; }
	*cp = '?'; return s + 1;
}
static int text_w(Font *ft, const char *s) {
	float x = 0; int cp, prev = 0;
	while (*s) {
		s = utf8(s, &cp);
		int adv, lsb; stbtt_GetCodepointHMetrics(&ft->f, cp, &adv, &lsb);
		if (prev) x += ft->scale * stbtt_GetCodepointKernAdvance(&ft->f, prev, cp);
		x += adv * ft->scale; prev = cp;
	}
	return (int)ceilf(x);
}
static void draw_cp(Font *ft, int cp, float x, int top, uint32_t rgb) {
	int w, h, xo, yo;
	unsigned char *bm = stbtt_GetCodepointBitmapSubpixel(&ft->f, ft->scale, ft->scale,
			x - floorf(x), 0, cp, &w, &h, &xo, &yo);
	if (!bm) return;
	for (int j = 0; j < h; j++)
		for (int i = 0; i < w; i++)
			blend((int)floorf(x) + xo + i, top + ft->ascent + yo + j, rgb, bm[j * w + i]);
	stbtt_FreeBitmap(bm, NULL);
}
static void draw_text(Font *ft, const char *s, float x, int top, uint32_t rgb) {
	int cp, prev = 0;
	while (*s) {
		s = utf8(s, &cp);
		if (prev) x += ft->scale * stbtt_GetCodepointKernAdvance(&ft->f, prev, cp);
		draw_cp(ft, cp, x, top, rgb);
		int adv, lsb; stbtt_GetCodepointHMetrics(&ft->f, cp, &adv, &lsb);
		x += adv * ft->scale; prev = cp;
	}
}

static void sleep_ms(int ms) {
	struct timespec t = { ms / 1000, (ms % 1000) * 1000000L };
	while (!stop && nanosleep(&t, &t) == -1) ;
}

int main(int argc, char **argv) {
	const char *icon = "none"; int ms = 3000; int opt;
	while ((opt = getopt(argc, argv, "i:t:")) != -1) {
		if (opt == 'i') icon = optarg;
		else if (opt == 't') ms = atoi(optarg);
	}
	if (optind >= argc) { fprintf(stderr, "usage: %s [-i charge|usb|midi|none] [-t ms] message\n", argv[0]); return 2; }
	const char *msg = argv[optind];
	if (getenv("OSD_CH")) OSD_CH = atoi(getenv("OSD_CH"));
	if (getenv("OSD_LYR")) OSD_LYR = atoi(getenv("OSD_LYR"));
	if (getenv("OSD_Z")) OSD_Z = atoi(getenv("OSD_Z"));

	/* replace a pop-up that is still showing */
	FILE *pf = fopen(PIDF, "r");
	if (pf) { int p = 0; if (fscanf(pf, "%d", &p) == 1 && p > 1 && p != getpid()) kill(p, SIGTERM); fclose(pf); }
	int lk = open(LOCK, O_CREAT | O_RDWR, 0644);
	for (int i = 0; i < 50 && flock(lk, LOCK_EX | LOCK_NB); i++) usleep(20000);
	pf = fopen(PIDF, "w"); if (pf) { fprintf(pf, "%d\n", getpid()); fclose(pf); }

	signal(SIGTERM, on_sig); signal(SIGINT, on_sig); signal(SIGHUP, on_sig);

	/* layout */
	Font ft, fi;
	font_init(&ft, font_text, 30);
	font_init(&fi, font_icons, 38);
	int iconcp = !strcmp(icon, "charge") ? 0xF140B /* battery-charging-high? fallback below */ :
	             !strcmp(icon, "usb") ? 984403 : !strcmp(icon, "midi") ? 985329 : 0;
	if (!strcmp(icon, "charge")) iconcp = 983617;  /* flash */
	int tw = text_w(&ft, msg);
	int iw = iconcp ? 38 + 14 : 0;
	BW = (tw + iw + 56 + 15) & ~15; if (BW > SCREEN_W - 24) BW = SCREEN_W - 24;
	BH = 72;

	dispfd = open("/dev/disp", O_RDWR);
	int ionfd = open("/dev/ion", O_RDWR);
	if (dispfd < 0 || ionfd < 0) { perror("open /dev/disp or /dev/ion"); return 1; }

	size_t len = (size_t)BW * BH * 4;
	len = (len + 4095) & ~4095UL;
	struct ion_allocation_data al = { len, 4096, ION_HEAP_DMA_MASK, 0, 0 };
	if (ioctl(ionfd, ION_IOC_ALLOC, &al)) { perror("ION alloc"); return 1; }
	struct ion_fd_data fdd = { al.handle, -1 };
	if (ioctl(ionfd, ION_IOC_MAP, &fdd)) { perror("ION map"); return 1; }
	px = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fdd.fd, 0);
	if (px == MAP_FAILED) { perror("mmap"); return 1; }
	memset(px, 0, len);

	/* draw: dark pill, accent icon, white text */
	round_rect(0, 0, BW, BH, BH / 2.0f, 0x16181d, 235);
	round_rect(1, 1, BW - 2, BH - 2, BH / 2.0f - 1, 0x16181d, 235);
	int x = (BW - (tw + iw)) / 2;
	if (iconcp) {
		uint32_t col = !strcmp(icon, "charge") ? 0x4ade80 : !strcmp(icon, "midi") ? 0x60a5fa : 0xfbbf24;
		draw_cp(&fi, iconcp, x, (BH - 38) / 2 - 2, col);
		x += iw;
	}
	draw_text(&ft, msg, x, (BH - 30) / 2 - 3, 0xffffff);
	msync(px, len, MS_SYNC);

	/* show on its own layer, top-centre */
	struct disp_layer_config2 c;
	memset(&c, 0, sizeof c);
	c.channel = OSD_CH; c.layer_id = OSD_LYR; c.enable = true;
	c.info.mode = LAYER_MODE_BUFFER;
	c.info.zorder = OSD_Z;
	c.info.alpha_mode = 0;          /* pixel alpha */
	c.info.alpha_value = 0xff;
	c.info.screen_win.x = (SCREEN_W - BW) / 2;
	c.info.screen_win.y = 28;
	c.info.screen_win.width = BW;
	c.info.screen_win.height = BH;
	c.info.fb.fd = fdd.fd;
	c.info.fb.size[0].width = BW; c.info.fb.size[0].height = BH;
	c.info.fb.align[0] = 4;
	c.info.fb.format = DISP_FORMAT_ARGB_8888;
	c.info.fb.color_space = DISP_BT601;
	c.info.fb.pre_multiply = false;
	c.info.fb.crop.x = 0; c.info.fb.crop.y = 0;
	c.info.fb.crop.width = (long long)BW << 32;
	c.info.fb.crop.height = (long long)BH << 32;
	c.info.fb.flags = DISP_BF_NORMAL;
	c.info.fb.scan = DISP_SCAN_PROGRESSIVE;
	c.info.fb.metadata_fd = -1;
	c.info.fb.trd_right_fd = -1;
	if (layer_set(&c)) { perror("DISP_LAYER_SET_CONFIG2"); layer_off(); return 1; }

	sleep_ms(ms);

	layer_off();
	usleep(40000);                   /* let the engine stop reading the buffer */
	munmap(px, len);
	close(fdd.fd);
	struct ion_handle_data hd = { al.handle };
	ioctl(ionfd, ION_IOC_FREE, &hd);
	pf = fopen(PIDF, "r");
	if (pf) { int p = 0; if (fscanf(pf, "%d", &p) == 1 && p == getpid()) unlink(PIDF); fclose(pf); }
	return 0;
}
