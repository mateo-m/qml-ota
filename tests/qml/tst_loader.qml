import QtQuick 2.15
import QtTest 1.15
import fbx.application 1.0
import "server.js" as Server

TestCase {
    id: tests

    property var app: null
    property var phases: []

    readonly property string first: Server.revision + " 1"

    name: "UpdateLoader"

    Component {
        id: keys

        TestEvent {}
    }

    function openApp(folder, channel, options) {
        var given = options || {};
        var part = Qt.createComponent(folder + "/main.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        SettingsFile.values = given.saved || {};
        SettingsFile.readyAfterMs = given.readyAfterMs === undefined ? 10 : given.readyAfterMs;
        tests.app = part.createObject(null);
        tests.phases = [];
        tests.app.loader.phaseChanged.connect(function () { tests.phases.push(tests.app.loader.phase); });
        tests.app.loader.channel = channel;
        for (var name in given.loader) tests.app.loader[name] = given.loader[name];
        tests.app.loader.start();

        return tests.app.loader;
    }

    function open(channel, options) { return openApp("../installed/app", Server.address + "/" + channel + "/", options); }

    function expectUpdate(loader, version) {
        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, true);
        compare(loader.item.version, version || "1.0.1");
        compare(loader.item.origin, "update");
        compare(loader.item.saved, tests.app.saved);
        tryCompare(tests.app.saved, "otaFailures", "");
    }

    function expectInstalled(loader, failures, origin) {
        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
        compare(loader.item.version, "1.0.0");
        compare(loader.item.origin, origin || "installed");
        compare(loader.item.title, "Clock 1.0.0");
        compare(loader.item.saved, tests.app.saved);
        compare(tests.app.saved.otaFailures, failures);
    }

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function test_newer_data() { return [{ tag: "newer" }, { tag: "content-hash" }]; }

    function test_newer(row) {
        expectUpdate(open(row.tag));
        compare(tests.phases, ["checking", "downloading", "starting", "ready"]);
        compare(tests.app.loader.item.title, "Clock 1.0.1");
    }

    function test_created_in_one_step() { expectUpdate(open("newer", { loader: { asynchronous: false } })); }

    function test_app_from_a_server() { expectUpdate(openApp(Server.address + "/hosted", Server.address + "/newer/")); }

    function test_installed_app_from_a_server() { expectInstalled(openApp(Server.address + "/hosted", ""), ""); }

    function test_size() {
        var loader = open("newer");

        expectUpdate(loader);
        compare(loader.item.width, 1280);
        compare(loader.item.height, 720);
    }

    function test_keys_data() {
        return [
            { tag: "update", channel: "newer" },
            { tag: "installed", channel: "gone" },
            { tag: "update of a loader that was off", channel: "newer", isOff: true },
            { tag: "installed in a loader that was off", channel: "gone", isOff: true }
        ];
    }

    function test_keys(row) {
        var loader = open(row.channel, { loader: { enabled: !row.isOff, visible: !row.isOff } });

        tests.app.requestActivate();
        tryCompare(tests.app, "active", true);
        tryCompare(loader, "ready", true);
        loader.enabled = true;
        loader.visible = true;

        var events = keys.createObject(tests.app.contentItem);

        verify(events.keyClick(Qt.Key_Down, Qt.NoModifier, -1));
        tryCompare(loader.item, "presses", 1);
    }

    function test_late_settings() { expectUpdate(open("newer", { readyAfterMs: 500 })); }

    function test_settings_that_never_come() {
        var loader = open("newer", { readyAfterMs: -1, loader: { settingsTimeout: 200 } });

        expectInstalled(loader, "");
        loader.settingsReady = true;
        wait(200);
        expectInstalled(loader, "");
    }

    function test_other_counter() {
        var loader = open("dead", { saved: { tries: Server.revision + " 1" }, loader: { failuresProperty: "tries", startTimeout: 200 } });

        expectInstalled(loader, "");
        compare(tests.app.saved.tries, Server.revision + " 2");
    }

    function test_no_counter_data() { return [{ tag: "absent" }, { tag: "count" }]; }

    function test_no_counter(row) { expectInstalled(open("newer", { loader: { failuresProperty: row.tag } }), ""); }

    function test_no_settings_object() {
        var loader = open("newer", { loader: { settings: null } });

        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
    }

    function test_update_that_does_not_start_data() {
        return [
            { tag: "broken" },
            { tag: "missing-part" },
            { tag: "reports-failure" },
            { tag: "fails-then-loads" },
            { tag: "cannot-create" },
            { tag: "stopped", loader: { downloadTimeout: 300, settingsTimeout: 60000 } },
            { tag: "stopped-part", loader: { downloadTimeout: 300, settingsTimeout: 60000 } },
            { tag: "dead", loader: { startTimeout: 300, settingsTimeout: 60000 } }
        ];
    }

    function test_update_that_does_not_start(row) {
        var loader = open(row.tag, { loader: row.loader });
        var kept = [];

        loader.phaseChanged.connect(function () { if (loader.phase === "installed") kept.push(loader.item); });
        expectInstalled(loader, tests.first);
        compare(kept, [null]);
        wait(100);
        expectInstalled(loader, tests.first);
    }

    function test_creation_that_takes_too_long() {
        var items = [];
        var loader = open("large", { loader: { startTimeout: 1 } });

        loader.itemChanged.connect(function () { if (loader.item) items.push(loader.item.origin); });
        expectInstalled(loader, tests.first);
        wait(300);
        compare(items, ["installed"]);
    }

    function test_three_starts() {
        var saved = {};

        [1, 2, 3].forEach(function (count) {
            var loader = open("reports-failure", { saved: saved });

            expectInstalled(loader, Server.revision + " " + count);
            verify(tests.phases.indexOf("downloading") !== -1);
            saved = { otaFailures: tests.app.saved.otaFailures };
            cleanup();
        });

        expectInstalled(open("reports-failure", { saved: saved }), Server.revision + " 3");
        compare(tests.phases, ["checking", "installed", "ready"]);
    }

    function test_counter_data() {
        return [
            { tag: "tried two times", failures: Server.revision + " 2" },
            { tag: "another revision", failures: "fedcba9876543210 3" },
            { tag: "damaged", failures: Server.revision },
            { tag: "not a number", failures: Server.revision + " NaN" }
        ];
    }

    function test_counter(row) { expectUpdate(open("newer", { saved: { otaFailures: row.failures } })); }

    function test_damaged_counter_counts_again() {
        expectInstalled(open("reports-failure", { saved: { otaFailures: Server.revision + " NaN" } }), tests.first);
    }

    function test_no_answer_data() {
        return [
            { tag: "gone" },
            { tag: "page" },
            { tag: "wrong-id" },
            { tag: "wrong-revision" },
            { tag: "absent" }
        ];
    }

    function test_no_answer(row) {
        expectInstalled(open(row.tag, { loader: row.loader }), "");
        compare(tests.phases, ["checking", "installed", "ready"]);
    }

    // The host can still send an answer that stops the app, so the next start does without a check.
    function test_host_that_is_silent() {
        expectInstalled(open("silent", { loader: { checkTimeout: 200 } }), "checking ");
        expectInstalled(open("newer", { saved: tests.close() }), "");
        expectUpdate(open("newer", { saved: tests.close() }));
    }

    function test_late_answer() {
        expectInstalled(open("late", { loader: { checkTimeout: 100 } }), "checking ");
        tryCompare(tests.app.saved, "otaFailures", "");
    }

    function test_up_to_date_data() {
        return [
            { tag: "older" },
            { tag: "older with another revision", channel: "older", revision: "fedcba9876543210" },
            { tag: "same" },
            { tag: "same revision", channel: "same", revision: Server.revision }
        ];
    }

    function test_up_to_date(row) {
        expectInstalled(open(row.channel || row.tag, { loader: { revision: row.revision || "" } }), "", "installed, up to date");
    }

    function test_same_version_with_another_revision() {
        expectUpdate(open("same", { loader: { revision: "fedcba9876543210" } }), "1.0.0");
    }

    function test_wrong_setup_data() {
        return [
            { tag: "no channel", channel: "" },
            { tag: "not https", channel: "http://apps.example.org/clock/" },
            { tag: "no slash at the end", channel: Server.address + "/newer" },
            { tag: "no version", channel: Server.address + "/newer/", version: "1.0" }
        ];
    }

    function test_wrong_setup(row) {
        var loader = openApp("../installed/app", row.channel, { loader: { version: row.version || "1.0.0" } });

        tryCompare(loader, "ready", true, 1000);
        compare(loader.isUpdate, false);
        compare(tests.app.saved.otaFailures, "");
    }

    function close() {
        var saved = { otaFailures: tests.app.saved.otaFailures };

        cleanup();

        return saved;
    }

    function test_app_that_ends_during_the_check_data() { return [{ tag: "no failures", failures: "" }, { tag: "failures", failures: Server.revision + " 2" }]; }

    function test_app_that_ends_during_the_check(row) {
        var loader = open("silent", { saved: { otaFailures: row.failures } });

        tryCompare(tests.app.saved, "otaFailures", "checking " + row.failures);

        var saved = tests.close();

        // The host possibly stopped the app, so one start does without it. A person who closed the app gets the update one start later.
        expectInstalled(open("newer", { saved: saved }), row.failures);
        compare(tests.phases, ["checking", "installed", "ready"]);
        expectUpdate(open("newer", { saved: tests.close() }));
    }

    // After the time limit, the mark stays for as long as Qt reads the answer. Here Qt must stop, because the host does not.
    function test_host_that_sends_without_an_end_data() { return [{ tag: "endless" }, { tag: "late-endless" }]; }

    function test_host_that_sends_without_an_end(row) {
        var loader = open(row.tag, { loader: { checkTimeout: 300 } });

        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
        tryCompare(tests.app.saved, "otaFailures", "");
    }

    function test_server_that_goes_away() {
        var loader = open("removed");
        var request = new XMLHttpRequest();

        expectUpdate(loader);
        request.open("GET", Server.address + "/removed/remove");
        request.send();
        tryCompare(request, "readyState", XMLHttpRequest.DONE);
        wait(200);
        expectUpdate(loader);
    }

    function test_failure_after_the_start() {
        var loader = open("fails-late");

        expectUpdate(loader);
        tryCompare(loader, "isUpdate", false);
        expectInstalled(loader, tests.first);
        compare(tests.phases, ["checking", "downloading", "starting", "ready", "installed", "ready"]);
    }

    function test_failures_after_the_start_add_up() {
        var loader = open("fails-late", { saved: { otaFailures: Server.revision + " 2" } });

        expectUpdate(loader);
        tryCompare(loader, "isUpdate", false);
        expectInstalled(loader, Server.revision + " 3");
    }

    function test_broken_installed_version() {
        var loader = open("gone", { loader: { entry: Server.address + "/broken/" + Server.revision + "/Root.qml" } });

        tryCompare(loader, "phase", "error");
        compare(loader.ready, false);
    }

    function test_second_start() {
        var loader = open("newer");

        loader.start();
        expectUpdate(loader);
        loader.start();
        compare(tests.phases, ["checking", "downloading", "starting", "ready"]);
    }
}
