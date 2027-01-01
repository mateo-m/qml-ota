"""qmltestrunner for a computer that has the PyQt5 or the PySide6 wheel but no Qt tools."""

import ctypes
import importlib.util
import os
import sys

MAJOR = 6 if importlib.util.find_spec("PySide6") else 5
wheel = os.path.dirname(importlib.util.find_spec("PySide6" if MAJOR == 6 else "PyQt5").origin)
if MAJOR == 5:
    qt = os.path.join(wheel, "Qt5")
elif os.name == "nt":
    qt = wheel
else:
    qt = os.path.join(wheel, "Qt")
os.environ["QT_PLUGIN_PATH"] = os.path.join(qt, "plugins")
os.environ["QML2_IMPORT_PATH"] = os.path.join(qt, "qml")
if os.name == "nt":
    # Without these, Qt has no letters to draw and sends the results to the debugger.
    os.environ.setdefault("QT_QPA_FONTDIR", os.path.join(os.environ["WINDIR"], "Fonts"))
    os.environ["QT_ASSUME_STDERR_HAS_CONSOLE"] = "1"
    folder = os.path.join(qt, "bin") if MAJOR == 5 else qt
    os.add_dll_directory(folder)
    os.environ["PATH"] = folder + os.pathsep + os.environ["PATH"]
    library = ctypes.CDLL(os.path.join(folder, f"Qt{MAJOR}QuickTest.dll"))
    run = getattr(library, "?quick_test_main@@YAHHPEAPEADPEBD1@Z")
else:
    library = ctypes.CDLL(os.path.join(qt, "lib", f"libQt{MAJOR}QuickTest.so.{MAJOR}"))
    run = library._Z15quick_test_mainiPPcPKcS2_
arguments = [argument.encode() for argument in sys.argv]
sys.exit(run(len(arguments), (ctypes.c_char_p * (len(arguments) + 1))(*arguments, None), b"qml", b""))
