"""Select exactly one disposable Android lab target. No device auto-discovery."""

import re
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Target:
    serial: str = field(repr=False)
    phone: bool

    @property
    def description(self):
        return "Dedicated USB test device" if self.phone else "Dedicated emulator"

    def check(self, adb):
        """Only read device properties. Never alter its clock, trust store or account."""
        if adb("get-state").strip() != "device":
            raise RuntimeError("The selected test device is unavailable")
        if self.phone and not adb("get-devpath").strip().startswith("usb:"):
            raise RuntimeError("Connect the dedicated phone by USB")

        def prop(name):
            return adb("shell", "getprop", name).strip()

        virtual = {prop("ro.kernel.qemu"), prop("ro.boot.qemu")}
        if self.phone:
            if not virtual.issubset({"", "0"}):
                raise RuntimeError("The selected target is not a USB phone")
        elif "1" not in virtual:
            raise RuntimeError("The selected target is not an emulator")
        if prop("sys.boot_completed") != "1":
            raise RuntimeError("Wait for the test device to finish booting")
        api = prop("ro.build.version.sdk")
        if not api.isdecimal() or int(api) < 29:
            raise RuntimeError("The minimum supported Android API is 29")
        return int(api)


def select(env):
    emulator = env.get("CHANNEL_EMULATOR")
    phone = env.get("CHANNEL_TEST_PHONE_SERIAL")
    if emulator is None and phone is None:
        return None
    if emulator is not None and phone is not None:
        raise ValueError("Choose exactly one Android test target")
    if emulator is not None:
        if not re.fullmatch(r"emulator-[0-9]{4,5}", emulator):
            raise ValueError("Provide one Android emulator serial")
        return Target(emulator, False)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,126}", phone) or phone.startswith(
        "emulator-"
    ):
        raise ValueError("Provide the serial of one dedicated USB test phone")
    return Target(phone, True)


def vacant(adb, package, port=None):
    # Ask only about the test ID. Include retained data from an earlier install.
    if adb("shell", "pm", "list", "packages", "-u", package).strip():
        raise RuntimeError("A test package is already present or package state is unavailable")
    if port and port in adb("reverse", "--list").split():
        raise RuntimeError("The requested reverse mapping is already in use")
