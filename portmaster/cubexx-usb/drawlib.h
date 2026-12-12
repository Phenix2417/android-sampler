/* shared drawing + display-layer helpers (from cubexx-osd) */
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

static int dispfd = -1;

static int layer_set_cfg(struct disp_layer_config2 *c) {
	static unsigned char buf[1024];          /* padding in case the kernel struct is larger */
	memset(buf, 0, sizeof buf);
	memcpy(buf, c, sizeof *c);
	unsigned long a[4] = { 0, (unsigned long)buf, 1, 0 };
	return ioctl(dispfd, DISP_LAYER_SET_CONFIG2, a);
}
static void layer_disable(int ch, int ly) {
	struct disp_layer_config2 c;
	memset(&c, 0, sizeof c);
	c.channel = ch; c.layer_id = ly; c.enable = false;
	layer_set_cfg(&c);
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

