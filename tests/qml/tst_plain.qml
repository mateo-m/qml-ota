import QtQuick 2.15
import QtTest 1.15
import "server.js" as Server

TestCase {
    id: tests

    property var app: null

    name: "PlainQtApp"

    function create() {
        var part = Qt.createComponent("../installed/app/plain.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        tests.app = part.createObject(null);
    }

    function open(channel) {
        create();
        tests.app.loader.channel = Server.address + "/" + channel + "/";
        tests.app.loader.start();
        tryCompare(tests.app.loader, "ready", true);

        return tests.app.loader;
    }

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function test_an_app_without_an_entry_shows_the_error() {
        create();
        tests.app.loader.entry = "";
        tests.app.loader.start();
        compare(tests.app.loader.phase, "error");
    }

    function test_opens_the_update() {
        var loader = open("newer");

        compare(loader.isUpdate, true);
        compare(loader.item.version, "1.0.1");
        compare(tests.app.saved.otaFailures, "");
    }

    function test_opens_the_installed_version_after_a_broken_update() {
        var loader = open("broken");

        compare(loader.isUpdate, false);
        compare(loader.item.version, "1.0.0");
        compare(tests.app.saved.otaFailures, Server.revision + " 1");
    }
}
