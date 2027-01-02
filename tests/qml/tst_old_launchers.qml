import QtQuick 2.15
import QtTest 1.15
import fbx.application 1.0
import "server.js" as Server

// Launchers that are on devices today. They cannot change, so each new publisher must work with them.
TestCase {
    id: tests

    property var app: null

    name: "OldLaunchers"

    function open(path, properties, saved) {
        var part = Qt.createComponent(path);

        compare(part.errorString(), "");
        SettingsFile.values = saved || {};
        SettingsFile.readyAfterMs = 10;
        tests.app = part.createObject(null, properties);

        return tests.app;
    }

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function openProperty(channel) {
        return open("../installed/old/property/main.qml", { channel: Server.address + "/" + channel + "/" });
    }

    function test_property_opens_the_update() {
        var launcher = openProperty("old-property-works");

        tryCompare(launcher.boot, "ready", true);
        compare(launcher.boot.remote, true);
        compare(launcher.boot.runtime.version, "1.0.1");
        compare(launcher.boot.runtime.title, "Clock 1.0.1");
        compare(launcher.saved.otaFailures, "");
    }

    function test_property_goes_back() {
        var launcher = openProperty("old-property-broken");

        tryCompare(launcher.boot, "ready", true);
        compare(launcher.boot.remote, false);
        compare(launcher.boot.runtime.version, "1.0.0");
        verify(/^[a-f0-9]{24} 1$/.test(launcher.saved.otaFailures));
    }

    // An old launcher knows no rollouts. It opens the stable version, and without one it asks for nothing.
    function test_property_ignores_a_rollout_data() {
        return [
            { tag: "stable version", channel: "live-old-second", version: "1.0.1" },
            { tag: "no stable version", channel: "live-old-first", version: "1.0.0" }
        ];
    }

    function test_property_ignores_a_rollout(row) {
        var launcher = openProperty(row.channel);

        tryCompare(launcher.boot, "ready", true);
        compare(launcher.boot.runtime.version, row.version);
        compare(launcher.saved.otaFailures, "");

        var request = new XMLHttpRequest();

        request.open("GET", Server.address + "/" + row.channel + "/requests");
        request.send();
        tryCompare(request, "readyState", XMLHttpRequest.DONE);
        compare(JSON.parse(request.responseText).filter(function (path) { return path.indexOf("ffff") !== -1 || path.indexOf("0000000000000000") !== -1; }), []);
    }

    function test_signals_opens_the_update() {
        var launcher = open("../installed/old-signals-works/main.qml", {}, { tries: Server.revision + " 2" });

        tryCompare(launcher, "phase", "ready");
        compare(launcher.app.isSavedReady, true);
        compare(launcher.app.isFallback, false);
        compare(launcher.app.saved.tries, "");
    }

    function test_signals_goes_back() {
        var launcher = open("../installed/old-signals-broken/main.qml", {});

        tryVerify(function () { return launcher.phase === "installed" && launcher.app !== null; });
        compare(launcher.app.isFallback, true);
        compare(launcher.app.saved.tries, Server.revision + " 1");
    }
}
