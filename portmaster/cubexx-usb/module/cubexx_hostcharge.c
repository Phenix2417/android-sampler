/*
 * cubexx_hostcharge - keep the RG CubeXX USB-C port in HOST mode while an
 * external supply (powered hub) charges it.
 *
 * Anbernic's usb_pmu_scan thread forces DEVICE mode whenever VBUS is present.
 * Loading this module pauses that thread (thread_suspend_flag) and runs the
 * stock "host_chose" sequence. Unloading resumes the stock scanner.
 *
 * Run cubexx-host.sh lock BEFORE loading, so PI16 (5V boost) is an input and
 * the host driver cannot switch the CubeXX's own 5V on.
 */
#include <linux/module.h>
#include <linux/kallsyms.h>
#include <linux/delay.h>
#include <linux/atomic.h>
#include <linux/power_supply.h>
#include <linux/regmap.h>

/*
 * Type-C CC mode of the AXP2202 PMIC (register 0xE3, bits 1:0: 1 = sink, 2 = source,
 * 3 = dual role). In dual-role mode the PMIC keeps toggling, so a powered hub sometimes sees
 * a "source" and refuses to feed power. While loaded, force sink so the hub always charges
 * us (USB data stays host - that is decided separately). cc=-1 leaves it alone.
 */
static int cc = 2;
module_param(cc, int, 0444);
#define AXP2202_CC_CTRL 0xE3
#define AXP2202_CC_STAT 0xE7
#define PROP_SET_CC 0x3b         /* this kernel's axp2202-usb set_property -> set_cc_status */
static struct power_supply *usbpsy;
static struct regmap *axp;
static unsigned int cc_saved;
static bool cc_changed;

static void cc_force(void)
{
	union power_supply_propval v = { .intval = cc };
	unsigned int before = 0, after = 0, stat = 0;

	if (cc < 0) return;
	usbpsy = power_supply_get_by_name("axp2202-usb");
	if (!usbpsy) { pr_err("hostcharge: axp2202-usb not found\n"); return; }
	axp = *(struct regmap **)((char *)power_supply_get_drvdata(usbpsy) + 16);
	if (!axp || regmap_read(axp, AXP2202_CC_CTRL, &before)) { pr_err("hostcharge: no regmap\n"); return; }
	cc_saved = before;
	power_supply_set_property(usbpsy, PROP_SET_CC, &v);
	regmap_read(axp, AXP2202_CC_CTRL, &after);
	regmap_read(axp, AXP2202_CC_STAT, &stat);
	cc_changed = true;
	pr_info("hostcharge: CC ctrl %02x -> %02x (status %02x)\n", before, after, stat);
}

/*
 * "Kick": open the CC lines for a moment, then go back to sink. An unpowered hub sits in
 * dead-battery mode; when its charger is plugged in later it may not look at the port again
 * until it sees a fresh attach. echo 1 > /sys/module/cubexx_hostcharge/parameters/kick
 */
static int kick_set(const char *val, const struct kernel_param *kp)
{
	unsigned int cur = 0;
	if (!cc_changed || !axp) return -ENODEV;
	regmap_read(axp, AXP2202_CC_CTRL, &cur);
	regmap_write(axp, AXP2202_CC_CTRL, cur & ~0x3);   /* CC off: looks unplugged */
	msleep(400);
	regmap_write(axp, AXP2202_CC_CTRL, cur);
	pr_info("hostcharge: CC kick (%02x)\n", cur);
	return 0;
}
static const struct kernel_param_ops kick_ops = { .set = kick_set, .get = param_get_int };
static int kick_dummy;
module_param_cb(kick, &kick_ops, &kick_dummy, 0200);

static void cc_restore(void)
{
	if (cc_changed && axp) {
		regmap_write(axp, AXP2202_CC_CTRL, cc_saved);
		pr_info("hostcharge: CC ctrl restored to %02x\n", cc_saved);
	}
	if (usbpsy) power_supply_put(usbpsy);
}
MODULE_LICENSE("GPL");

enum { ROLE_NULL = 0, ROLE_HOST = 1, ROLE_DEVICE = 2 };

static atomic_t *suspend_flag;
static void *cfg;
static int  (*get_role)(void);
static void (*ins_host)(void), (*rm_host)(void), (*rm_dev)(void);
static void (*msg_center)(void *);

#define LOOK(var, name) do { var = (void *)kallsyms_lookup_name(name); \
	if (!var) { pr_err("hostcharge: missing %s\n", name); return -ENOENT; } } while (0)

static int __init hc_init(void)
{
	LOOK(suspend_flag, "thread_suspend_flag");
	LOOK(cfg,          "g_usb_cfg");
	LOOK(get_role,     "get_usb_role");
	LOOK(ins_host,     "hw_insmod_usb_host");
	LOOK(rm_host,      "hw_rmmod_usb_host");
	LOOK(rm_dev,       "hw_rmmod_usb_device");
	LOOK(msg_center,   "usb_msg_center");

	atomic_set(suspend_flag, 1);
	msleep(1500);			/* let an in-flight scan finish */

	pr_info("hostcharge: scanner paused, role was %d\n", get_role());
	if (get_role() != ROLE_HOST) {
		rm_host();
		rm_dev();
		msg_center(cfg);
		ins_host();
		msg_center(cfg);
	}
	pr_info("hostcharge: role now %d\n", get_role());
	cc_force();
	return 0;
}

static void __exit hc_exit(void)
{
	cc_restore();
	rm_host();
	msg_center(cfg);
	atomic_set(suspend_flag, 0);	/* stock scanner decides again */
	pr_info("hostcharge: released, stock scanner resumed\n");
}
module_init(hc_init);
module_exit(hc_exit);
