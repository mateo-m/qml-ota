"""Records docs/update.webp: an installed app, a real `qml-ota publish`, and the next start of the app.

Needs PyQt5, Bun and ffmpeg. Qt gets a clock that moves by one step for each frame, so a slow computer
records the same frames as a fast one.
"""

import functools
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(__file__).resolve().parent.parent
os.environ["QSG_FIXED_ANIMATION_STEP"] = "1"
os.environ["QSG_RENDER_LOOP"] = "windows"

from PyQt5.QtCore import Qt, QUrl
from PyQt5.QtGui import QFont, QGuiApplication, QImage
from PyQt5.QtQuick import QQuickView

# Qt moves the clock by 16 ms for each frame. The recording keeps one frame of two.
STEP = 0.016
KEEP = 2
SCALE = 2
WIDTH, HEIGHT = 800, 560
LENGTH = 11.5
COMMAND = ["publish", "--id", "org.example.clock", "--version", "1.0.1", "--entry", "Root.qml"]
FOLDERS = ["--source", "app", "--channel", "site/clock/1"]

STAGE = """
import QtQuick 2.15

Rectangle {
    id: stage

    property real seconds: 0
    property string channel
    property string revision
    property bool isOpen: seconds < 6.2 || seconds > 7.4
    readonly property string command: "%s \\\\\\n    %s"
    readonly property int typed: Math.max(0, Math.min(command.length, (seconds - 1.6) * 60))
    signal published()

    onSecondsChanged: if (seconds > 4.4 && !revision) published()

    width: %d
    height: %d
    color: "#cdd5de"

    NumberAnimation on seconds { from: 0; to: 1000; duration: 1000000 }

    Item {
        width: stage.width / %d
        height: stage.height / %d
        scale: %d
        transformOrigin: Item.TopLeft

        Rectangle {
            id: device

            x: 80; y: 24; width: 640; height: 360
            radius: 10
            color: "#101418"
            visible: opacity > 0
            layer { enabled: opacity < 1; textureSize: Qt.size(1280, 720) }
            opacity: stage.isOpen ? 1 : 0
            scale: stage.isOpen ? 1 : 0.94
            Behavior on opacity { NumberAnimation { duration: 180 } }
            Behavior on scale { NumberAnimation { duration: 180; easing.type: Easing.OutCubic } }

            Loader {
                anchors { fill: parent; margins: 6 }
                clip: true
                active: parent.visible
                onActiveChanged: if (active) setSource("device/Launcher.qml", { channel: stage.channel })
                Component.onCompleted: setSource("device/Launcher.qml", { channel: stage.channel })
            }
        }

        Text {
            x: 80; y: 24; width: 640; height: 360
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            text: "The app is closed"
            color: "#5b6875"
            font.pixelSize: 18
            visible: !device.visible
        }

        Rectangle {
            x: 80; y: 408; width: 640; height: 128
            radius: 10
            color: "#1b2027"

            Text {
                x: 20; y: 18
                textFormat: Text.PlainText
                text: "$ " + stage.command.slice(0, stage.typed) + (stage.revision ? "\\n" + stage.revision + "\\n$ " : "") + (Math.floor(stage.seconds * 2) %% 2 ? "" : "\\u2588")
                color: "#d7dee6"
                font { family: "Consolas"; pixelSize: 15 }
                lineHeight: 1.35
            }
        }
    }
}
""" % (
    " ".join(["qml-ota", *COMMAND]), " ".join(FOLDERS),
    WIDTH * SCALE, HEIGHT * SCALE, SCALE, SCALE, SCALE,
)


class Site(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def publish():
    run = subprocess.run(["bun", str(root / "src/cli.ts"), *COMMAND, *FOLDERS], cwd=folder, capture_output=True, text=True, check=True)
    view.rootObject().setProperty("revision", run.stdout.strip())


app = QGuiApplication(sys.argv)
app.setFont(QFont("Segoe UI"))
folder = Path(tempfile.mkdtemp())
# The developer has version 1.0.1, and the package on the device has 1.0.0.
shutil.copytree(root / "example/1.0.1", folder / "app")
shutil.copytree(root / "example/1.0.0", folder / "device/app")
shutil.copytree(root / "qml", folder / "device/ota")
shutil.copy(root / "example/Launcher.qml", folder / "device")
(folder / "site").mkdir()
(folder / "stage.qml").write_text(STAGE, encoding="utf-8")
site = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Site, directory=str(folder / "site")))
threading.Thread(target=site.serve_forever, daemon=True).start()

view = QQuickView()
view.setFlags(Qt.Tool | Qt.FramelessWindowHint | Qt.WindowDoesNotAcceptFocus | Qt.WindowTransparentForInput)
view.setInitialProperties({"channel": f"http://127.0.0.1:{site.server_port}/clock/1/"})
view.setSource(QUrl.fromLocalFile(str(folder / "stage.qml")))
if view.status() != QQuickView.Ready:
    sys.exit("\n".join(error.toString() for error in view.errors()))
view.rootObject().published.connect(publish)

encoder = subprocess.Popen(
    [
        "ffmpeg", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pixel_format", "bgra", "-video_size", f"{WIDTH * SCALE}x{HEIGHT * SCALE}",
        "-framerate", str(1 / STEP / KEEP), "-i", "-",
        "-c:v", "libwebp_anim", "-quality", "80", "-compression_level", "4", "-loop", "0",
        str(root / "docs/update.webp"),
    ],
    stdin=subprocess.PIPE,
)
# The first frames wait for the start of the installed app.
LEAD = 0.5
taken = 0


def take():
    global taken
    seconds = view.rootObject().property("seconds")
    if seconds >= LENGTH:
        app.quit()
    elif seconds >= LEAD + taken * STEP * KEEP:
        image = view.grabWindow().convertToFormat(QImage.Format_RGB32)
        bits = image.constBits()
        bits.setsize(image.sizeInBytes())
        encoder.stdin.write(bits)
        taken += 1
    # Without a change in view, Qt draws no frame, and the clock would go on without the recording.
    view.update()


view.frameSwapped.connect(take)
view.setPosition(-20000, 0)
view.show()
app.exec()
encoder.stdin.close()
shutil.rmtree(folder, ignore_errors=True)
if encoder.wait():
    sys.exit("ffmpeg failed")
