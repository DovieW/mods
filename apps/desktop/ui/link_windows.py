"""The Windows Default Apps picker owns the user's protocol choices."""

import ctypes
import os

from link_routing import KEY

ID = "DovieW.Mods.ChromeURL"
NAME = "Desktop Mods Link Routing"
CAP = r"Software\DovieW\LinkRouting\Capabilities"
CLASS = "Software\\Classes\\" + ID
REGISTERED = r"Software\RegisteredApplications"


def handlers():
    # ASSOCF_IS_PROTOCOL, ASSOCSTR_PROGID. Never inspect or write UserChoice.
    query = ctypes.windll.shlwapi.AssocQueryStringW
    result = {}
    for scheme in ("http", "https"):
        text = ctypes.create_unicode_buffer(1024)
        size = ctypes.c_uint(len(text))
        if query(0x1000, 20, scheme, None, text, ctypes.byref(size)):
            raise ValueError("Check HTTP and HTTPS in Windows Default apps.")
        result[scheme] = text.value
    return result


def registration(path, profile):
    icon = f'"{path}",0'
    return {
        CLASS: {"": NAME, "URL Protocol": ""},
        CLASS + r"\DefaultIcon": {"": icon},
        # Chrome parses everything after this switch as a single URL, even
        # if the calling app passes spaces or quotes. Never invoke cmd.
        CLASS + r"\shell\open\command": {
            "": f'"{path}" --profile-directory="{profile}" --single-argument %1'
        },
        CAP: {
            "ApplicationName": NAME,
            "ApplicationDescription": "Open web links in your chosen Chrome profile.",
            "ApplicationIcon": icon,
        },
        CAP + r"\URLAssociations": {"http": ID, "https": ID},
        REGISTERED: {NAME: CAP},
    }


def refresh():
    ctypes.windll.shell32.SHChangeNotify(0x08000000, 0, None, None)


def settings():
    os.startfile(
        "ms-settings:defaultapps?registeredAppUser=Desktop%20Mods%20Link%20Routing"
    )


def install(state, path, profile):
    import winreg

    for key, values in registration(path, profile).items():
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as handle:
            for name, value in values.items():
                winreg.SetValueEx(handle, name, 0, winreg.REG_SZ, value)
    state.set(KEY, {"profile": profile})
    refresh()
    if any(v.casefold() != ID.casefold() for v in handlers().values()):
        settings()


def restore(state):
    if any(v.casefold() == ID.casefold() for v in handlers().values()):
        settings()
        raise ValueError(
            "Select your browser for HTTP and HTTPS in Windows, then choose Restore defaults again."
        )
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, REGISTERED, 0, winreg.KEY_SET_VALUE
        ) as handle:
            winreg.DeleteValue(handle, NAME)
    except FileNotFoundError:
        pass
    for key in [
        CAP + r"\URLAssociations",
        CAP,
        CLASS + r"\shell\open\command",
        CLASS + r"\shell\open",
        CLASS + r"\shell",
        CLASS + r"\DefaultIcon",
        CLASS,
    ]:
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        except FileNotFoundError:
            pass
    state.set(KEY, None)
    refresh()
