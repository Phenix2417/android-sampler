/*
 * cubexx-menu - SELECT + MENU system overlay for choosing the CubeXX USB-C mode.
 *
 * Runs in the background (started by cubexx-autohost.sh). Watches the built-in controller;
 * on SELECT + MENU it grabs the controller (so the running app doesn't see the presses),
 * draws a menu on its own display-engine layer above everything, and runs
 *   cubexx-autohost.sh set charge|battery|stock   or   cubexx-autohost.sh kick
 *
 *   D-pad up/down: move    A: choose    B / SELECT+MENU: close
 *
 * cubexx-menu -l   prints controller events (to find button codes).
 * Button codes can be overridden in /userdata/system/cubexx-menu.conf, e.g.
 *   select=314 menu=316 a=305 b=304 up=544 down=545
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <signal.h>
#include <poll.h>
#include <time.h>
#include <math.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <linux/input.h>

typedef uint32_t u32; typedef uint64_t u64; typedef uint8_t u8;
typedef int32_t s32; typedef int64_t s64; typedef uint16_t u16;
#include "sunxi_display2.h"
#define STB_TRUETYPE_IMPLEMENTATION
#define STBTT_STATIC
#include "stb_truetype.h"
#include "font_text.h"
#include "font_icons.h"
#include "drawlib.h"

#define CHECK_CP 983340
#define REFRESH_CP 984144
#define HELPER "/userdata/system/cubexx-autohost.sh"
#define CONF   "/userdata/system/cubexx-menu.conf"
#define MENU_CH  3
#define MENU_LYR 0
#define MENU_Z   3

static int K_SELECT = BTN_SELECT, K_MENU = BTN_MODE, K_A = BTN_EAST, K_B = BTN_SOUTH;
static int K_UP = BTN_DPAD_UP, K_DOWN = BTN_DPAD_DOWN;

/* ---------------------------------------------------------------- input */
#define MAXDEV 8
static int devs[MAXDEV], ndev;
static bool held[KEY_CNT];

static bool has_key(int fd, int code) {
	unsigned long bits[KEY_CNT / (8 * sizeof(long)) + 1];
	memset(bits, 0, sizeof bits);
	if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof bits), bits) < 0) return false;
	return bits[code / (8 * sizeof(long))] >> (code % (8 * sizeof(long))) & 1;
}
static void open_devices(bool all) {
	DIR *d = opendir("/dev/input");
	struct dirent *e;
	ndev = 0;
	while (d && (e = readdir(d)) && ndev < MAXDEV) {
		if (strncmp(e->d_name, "event", 5)) continue;
		char p[64]; snprintf(p, sizeof p, "/dev/input/%s", e->d_name);
		int fd = open(p, O_RDWR | O_NONBLOCK);
		if (fd < 0) continue;
		char name[128] = "";
		ioctl(fd, EVIOCGNAME(sizeof name), name);
		if (all || (has_key(fd, K_SELECT) && has_key(fd, K_MENU))) {
			fprintf(stderr, "cubexx-menu: using %s (%s)\n", p, name);
			devs[ndev++] = fd;
		} else close(fd);
	}
	if (d) closedir(d);
}
static void grab(bool on) {
	for (int i = 0; i < ndev; i++) ioctl(devs[i], EVIOCGRAB, on ? 1 : 0);
}
/* put an event back into the device, so the app (no longer grabbed) receives it */
static void inject(int fd, int type, int code, int value) {
	struct input_event ev; memset(&ev, 0, sizeof ev);
	ev.type = type; ev.code = code; ev.value = value;
	if (write(fd, &ev, sizeof ev)) {}
	ev.type = EV_SYN; ev.code = SYN_REPORT; ev.value = 0;
	if (write(fd, &ev, sizeof ev)) {}
}
static bool all_released(void) {
	for (int i = 0; i < KEY_CNT; i++) if (held[i]) return false;
	return true;
}

/* ---------------------------------------------------------------- state */
static char *readline_cmd(const char *cmd, char *buf, size_t n) {
	buf[0] = 0;
	FILE *f = popen(cmd, "r");
	if (f) { if (fgets(buf, n, f)) buf[strcspn(buf, "\n")] = 0; pclose(f); }
	return buf;
}
static char *readfile(const char *path, char *buf, size_t n) {
	buf[0] = 0;
	FILE *f = fopen(path, "r");
	if (f) { if (fgets(buf, n, f)) buf[strcspn(buf, "\n")] = 0; fclose(f); }
	return buf;
}

/* ---------------------------------------------------------------- menu */
typedef struct { const char *title, *sub, *cmd, *mode; int icon; uint32_t col; } Item;
static const Item items[] = {
	{ "Charge + USB host", "Keyboard through a hub with charger", "set charge",  "charge",  983617, 0x4ade80 },
	{ "Battery USB host",  "CubeXX powers the keyboard (no charging)", "set battery", "battery", 984403, 0xfbbf24 },
	{ "Stock",             "Anbernic's own behaviour",            "set stock",   "stock",   984741, 0x9ca3af },
	{ "Re-detect hub",     "Charger plugged in after the hub?",   "kick",        NULL,      REFRESH_CP, 0x60a5fa },
	{ "Close",             NULL,                                   NULL,          NULL,      983382, 0x9ca3af },
};
#define NITEMS (int)(sizeof items / sizeof items[0])
#define MW 600
#define ROW 66
#define HEAD 108
#define MH (HEAD + NITEMS * ROW + 22)

static Font fTitle, fItem, fSub, fIcon;
static int ionfd = -1, bufd = -1, ionh;
static int bufds[2]; static uint32_t *ionpx[2], *lastpx; static int front = -1;
static size_t buflen;
static bool shown;

static void draw_menu(int sel) {
	char mode[32], online[8], midi[96], line[160];
	readfile("/userdata/system/cubexx-usb-mode", mode, sizeof mode);
	if (!mode[0]) strcpy(mode, "charge");
	readfile("/sys/class/power_supply/axp2202-usb/online", online, sizeof online);
	readline_cmd("sed -n 's/.*USB-Audio - //p' /proc/asound/cards | head -1", midi, sizeof midi);

	memset(px, 0, buflen);
	round_rect(0, 0, BW, BH, 26, 0x16181d, 245);
	draw_text(&fTitle, "USB-C mode", 28, 22, 0xffffff);
	snprintf(line, sizeof line, "%s  ·  %s", online[0] == '1' ? "Power in" : "No power in",
	         midi[0] ? midi : "no MIDI device");
	draw_text(&fSub, line, 28, 64, 0x9ca3af);

	for (int i = 0; i < NITEMS; i++) {
		int y = HEAD + i * ROW;
		if (i == sel) round_rect(14, y, BW - 28, ROW - 6, 14, 0x2b2f38, 255);
		int x = 32;
		if (items[i].icon) draw_cp(&fIcon, items[i].icon, x, y + (ROW - 6 - 30) / 2 - 2, items[i].col);
		x += 46;
		int ty = items[i].sub ? y + 7 : y + (ROW - 6 - 26) / 2 - 2;
		draw_text(&fItem, items[i].title, x, ty, 0xffffff);
		if (items[i].sub) draw_text(&fSub, items[i].sub, x, y + 36, 0x9ca3af);
		if (items[i].mode && !strcmp(items[i].mode, mode)) {   /* current mode: check mark */
			draw_cp(&fIcon, CHECK_CP, BW - 64, y + (ROW - 6 - 30) / 2 - 2, 0x4ade80);
		}
	}
}

static bool show_fd(int fd) {
	struct disp_layer_config2 c;
	memset(&c, 0, sizeof c);
	c.channel = MENU_CH; c.layer_id = MENU_LYR; c.enable = true;
	c.info.mode = LAYER_MODE_BUFFER;
	c.info.zorder = MENU_Z;
	c.info.alpha_mode = 0;
	c.info.alpha_value = 0xff;
	c.info.screen_win.x = (SCREEN_W - BW) / 2;
	c.info.screen_win.y = (SCREEN_H - BH) / 2;
	c.info.screen_win.width = BW;
	c.info.screen_win.height = BH;
	c.info.fb.fd = fd;
	c.info.fb.size[0].width = BW; c.info.fb.size[0].height = BH;
	c.info.fb.align[0] = 4;
	c.info.fb.format = DISP_FORMAT_ARGB_8888;
	c.info.fb.color_space = DISP_BT601;
	c.info.fb.crop.width = (long long)BW << 32;
	c.info.fb.crop.height = (long long)BH << 32;
	c.info.fb.flags = DISP_BF_NORMAL;
	c.info.fb.scan = DISP_SCAN_PROGRESSIVE;
	c.info.fb.metadata_fd = -1;
	c.info.fb.trd_right_fd = -1;
	if (layer_set_cfg(&c)) { perror("cubexx-menu: show"); return false; }
	shown = true;
	return true;
}
static void hide(void) {
	if (shown) layer_disable(MENU_CH, MENU_LYR);
	shown = false;
}
/* Double-buffered: px is an off-screen canvas; only a changed frame is copied into the
   buffer that is NOT on screen, then the layer is switched to it - no flashing. */
static bool present(void) {
	if (front >= 0 && shown && !memcmp(px, lastpx, buflen)) return true;
	int back = front == 0 ? 1 : 0;
	memcpy(ionpx[back], px, buflen);
	memcpy(lastpx, px, buflen);
	if (!show_fd(bufds[back])) return false;
	front = back;
	return true;
}
static bool show(void) { front = -1; return present(); }

static void on_term(int s) { (void)s; hide(); grab(false); _exit(0); }

static void run_helper(const char *args) {
	char cmd[256];
	snprintf(cmd, sizeof cmd, HELPER " %s >/dev/null 2>&1 &", args);
	if (system(cmd)) {}
}

static void load_conf(void) {
	FILE *f = fopen(CONF, "r");
	if (!f) return;
	char k[32]; int v;
	while (fscanf(f, " %31[a-z]=%d", k, &v) == 2) {
		if (!strcmp(k, "select")) K_SELECT = v; else if (!strcmp(k, "menu")) K_MENU = v;
		else if (!strcmp(k, "a")) K_A = v; else if (!strcmp(k, "b")) K_B = v;
		else if (!strcmp(k, "up")) K_UP = v; else if (!strcmp(k, "down")) K_DOWN = v;
	}
	fclose(f);
}

int main(int argc, char **argv) {
	load_conf();
	if (argc > 1 && !strcmp(argv[1], "-l")) {     /* key discovery */
		open_devices(true);
		struct pollfd pf[MAXDEV];
		for (int i = 0; i < ndev; i++) pf[i] = (struct pollfd){ devs[i], POLLIN, 0 };
		time_t end = time(NULL) + (argc > 2 ? atoi(argv[2]) : 30);
		while (time(NULL) < end) {
			if (poll(pf, ndev, 500) <= 0) continue;
			for (int i = 0; i < ndev; i++) {
				struct input_event ev;
				while (read(devs[i], &ev, sizeof ev) == sizeof ev)
					if (ev.type == EV_KEY || ev.type == EV_ABS)
						printf("dev%d type=%d code=%d value=%d\n", i, ev.type, ev.code, ev.value), fflush(stdout);
			}
		}
		return 0;
	}

	open_devices(false);
	if (!ndev) { fprintf(stderr, "cubexx-menu: no controller with SELECT and MENU found\n"); return 1; }
	signal(SIGTERM, on_term); signal(SIGINT, on_term); signal(SIGCHLD, SIG_IGN);

	font_init(&fTitle, font_text, 32);
	font_init(&fItem, font_text, 25);
	font_init(&fSub, font_text, 18);
	font_init(&fIcon, font_icons, 30);
	BW = MW; BH = MH;
	buflen = ((size_t)BW * BH * 4 + 4095) & ~4095UL;

	dispfd = open("/dev/disp", O_RDWR);
	ionfd = open("/dev/ion", O_RDWR);
	if (dispfd < 0 || ionfd < 0) { perror("cubexx-menu: open"); return 1; }
	for (int k = 0; k < 2; k++) {
		struct ion_allocation_data al = { buflen, 4096, ION_HEAP_DMA_MASK, 0, 0 };
		if (ioctl(ionfd, ION_IOC_ALLOC, &al)) { perror("cubexx-menu: ION alloc"); return 1; }
		struct ion_fd_data fdd = { al.handle, -1 };
		if (ioctl(ionfd, ION_IOC_MAP, &fdd)) { perror("cubexx-menu: ION map"); return 1; }
		bufds[k] = fdd.fd;
		ionpx[k] = mmap(NULL, buflen, PROT_READ | PROT_WRITE, MAP_SHARED, fdd.fd, 0);
		if (ionpx[k] == MAP_FAILED) { perror("cubexx-menu: mmap"); return 1; }
	}
	px = malloc(buflen); lastpx = malloc(buflen);
	if (!px || !lastpx) return 1;

	struct pollfd pf[MAXDEV];
	for (int i = 0; i < ndev; i++) pf[i] = (struct pollfd){ devs[i], POLLIN, 0 };

	bool open_ = false, closing = false;
	bool pending = false;     /* SELECT is down and grabbed: waiting to see if M follows */
	int pend_dev = 0;
	int skip_sel = 0;         /* our own re-injected SELECT presses coming back to us */
	int sel = 0;
	for (;;) {
		int r = poll(pf, ndev, open_ ? 1000 : -1);
		if (r == 0 && open_ && !closing) { draw_menu(sel); present(); }   /* refresh status line */
		for (int i = 0; i < ndev; i++) {
			struct input_event ev;
			while (read(devs[i], &ev, sizeof ev) == sizeof ev) {
				if (ev.type == EV_KEY && ev.code < KEY_CNT) held[ev.code] = ev.value != 0;

				/* ---- hotkey detection: grab as soon as SELECT goes down, so the app
				        never sees SELECT + M; give SELECT back if anything else follows */
				if (!open_ && !pending) {
					if (ev.type == EV_KEY && ev.code == K_SELECT && ev.value == 1) {
						if (skip_sel > 0) { skip_sel--; continue; }
						grab(true); pending = true; pend_dev = i;
					}
					continue;
				}
				if (pending) {
					if (ev.type == EV_SYN || ev.type == EV_MSC) continue;
					if (ev.type == EV_KEY && ev.code == K_MENU && ev.value == 1) {   /* SELECT + M */
						pending = false;
						open_ = true; closing = false;
						char m[32]; readfile("/userdata/system/cubexx-usb-mode", m, sizeof m);
						sel = !strcmp(m, "battery") ? 1 : !strcmp(m, "stock") ? 2 : 0;
						draw_menu(sel);
						if (!show()) closing = true;
						continue;
					}
					if (ev.type == EV_KEY && ev.code == K_SELECT && ev.value == 2) continue;
					bool other = ev.type == EV_KEY ||
					             (ev.type == EV_ABS && (ev.code == ABS_HAT0X || ev.code == ABS_HAT0Y));
					if (!other) continue;            /* stick noise while SELECT is held */
					/* Not the hotkey: hand everything back to the app. The app already got SELECT
					   down (it arrived before the grab). The input core drops an injected event
					   that matches the current state, so send the opposite first, then the value. */
					pending = false;
					grab(false);
					if (ev.type == EV_KEY && ev.code == K_SELECT && ev.value == 0) {
						skip_sel++;
						inject(devs[pend_dev], EV_KEY, K_SELECT, 1);    /* app: SELECT up */
						inject(devs[pend_dev], EV_KEY, K_SELECT, 0);
					} else if (ev.type == EV_KEY) {
						inject(devs[i], EV_KEY, ev.code, !ev.value);
						inject(devs[i], EV_KEY, ev.code, ev.value);
					} else {
						inject(devs[i], EV_ABS, ev.code, 0);
						inject(devs[i], EV_ABS, ev.code, ev.value);
					}
					continue;
				}

				/* ---- menu is open */
				int key = -1;
				if (ev.type == EV_KEY && ev.code < KEY_CNT && ev.value) key = ev.code;
				else if (ev.type == EV_ABS && ev.code == ABS_HAT0Y && ev.value) key = ev.value < 0 ? K_UP : K_DOWN;
				if (key < 0 || closing) continue;
				if (key == K_UP) { sel = (sel + NITEMS - 1) % NITEMS; draw_menu(sel); present(); }
				else if (key == K_DOWN) { sel = (sel + 1) % NITEMS; draw_menu(sel); present(); }
				else if (key == K_B || (key == K_MENU && held[K_SELECT]) || (key == K_SELECT && held[K_MENU])) closing = true;
				else if (key == K_A) {
					if (items[sel].cmd) run_helper(items[sel].cmd);
					closing = true;
				}
				if (closing) hide();
			}
		}
		/* give the controller back only after every button is let go, so the app
		   doesn't receive a half press */
		if (open_ && closing && all_released()) {
			grab(false); open_ = false; closing = false;
			/* the app saw SELECT go down just before the grab, but not the release:
			   tell it SELECT is up now (press+release, see above) */
			skip_sel++;
			inject(devs[pend_dev], EV_KEY, K_SELECT, 1);
			inject(devs[pend_dev], EV_KEY, K_SELECT, 0);
		}
	}
}
