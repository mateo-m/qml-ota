import QtQuick 2.15
import QtQuick.LocalStorage 2.15
import QtTest 1.15
import "server.js" as Server

TestCase {
    id: tests

    property var app: null
    property var phases: []
    property string channel

    name: "KeptUpdates"

    function ask(action) {
        var request = new XMLHttpRequest();

        request.open("GET", Server.address + "/" + tests.channel + "/" + action);
        request.send();
        tryCompare(request, "readyState", XMLHttpRequest.DONE);
        compare(request.status, 200);

        return request.responseText;
    }

    function publish(version, options) { return ask("publish?version=" + version + (options || "")); }

    function readRequests() { return JSON.parse(ask("requests")); }

    function readParts() { return readRequests().filter(function (path) { return path.indexOf("parts/") === 0; }); }

    function open(options) {
        var given = options || {};
        var saved = tests.app ? tests.app.saved.otaFailures : "";

        if (tests.app) close();

        var part = Qt.createComponent("../installed/" + (given.app || "app") + "/plain.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        tests.app = part.createObject(null);
        tests.app.saved.otaFailures = "saved" in given ? given.saved : saved;
        tests.phases = [];
        tests.app.loader.phaseChanged.connect(function () { tests.phases.push(tests.app.loader.phase); });
        tests.app.loader.channel = Server.address + "/" + tests.channel + "/";
        tests.app.loader.updateProperties = { origin: "update" };
        tests.app.loader.keep = true;
        for (var name in given.loader) tests.app.loader[name] = given.loader[name];
        tests.app.loader.start();

        return tests.app.loader;
    }

    function close() {
        tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function expectVersion(loader, version) {
        tryCompare(loader, "ready", true);
        tryVerify(function () { return loader.item && loader.item.version === version; });
        compare(loader.isUpdate, version !== "1.0.0");
    }

    function init() {
        tests.channel = "live-" + Date.now() + "-" + Math.round(Math.random() * 1000000);
        clear();
    }

    function cleanup() { if (tests.app) close(); }

    function cleanupTestCase() { clear(); }

    // The channels share the parts on the device.
    function clear() {
        LocalStorage.openDatabaseSync("quilm org.example.clock", "", "", 0).transaction(function (transaction) {
            transaction.executeSql("DROP TABLE IF EXISTS releases");
            transaction.executeSql("DROP TABLE IF EXISTS parts");
        });
    }

    function getKinds() { return [{ tag: "unsigned", sign: "", keys: [] }, { tag: "signed", sign: "&signed", keys: [Server.key] }]; }

    function test_downloads_only_what_changed_data() { return getKinds(); }

    function test_downloads_only_what_changed(row) {
        var first = publish("1.0.1", row.sign);
        var options = { loader: { publicKeys: row.keys } };
        var loader = open(options);

        expectVersion(loader, "1.0.1");
        compare(loader.item.title, "Clock 1.0.1");
        compare(tests.phases, ["checking", "downloading", "starting", "ready"]);
        compare(loader.updateStatus, "current");
        compare(tests.app.saved.otaFailures, "");

        var requests = readRequests();

        compare(requests[1], first + ".parts.json");
        verify(requests.length - 2 > 1);
        verify(requests.every(function (path) { return path.indexOf(first + "/") !== 0; }));

        expectVersion(open(options), "1.0.1");
        compare(readRequests(), ["current.json"]);
        compare(tests.phases, ["checking", "starting", "ready"]);

        publish("1.0.2", row.sign);
        expectVersion(open(options), "1.0.2");
        compare(readParts().length, 1);
    }

    function test_opens_without_a_network_data() { return getKinds(); }

    function test_opens_without_a_network(row) {
        var options = { loader: { publicKeys: row.keys } };

        publish("1.0.1", row.sign);
        expectVersion(open(options), "1.0.1");
        ask("down");
        expectVersion(open(options), "1.0.1");
        compare(tests.app.loader.updateStatus, "failed");
    }

    function test_follows_a_host_that_moved_data() { return getKinds(); }

    function test_follows_a_host_that_moved(row) {
        var options = { loader: { publicKeys: row.keys, channel: Server.address + "/moved/" + tests.channel + "/" } };

        publish("1.0.1", row.sign);
        expectVersion(open(options), "1.0.1");
        readRequests();
        publish("1.0.2", row.sign);
        expectVersion(open(options), "1.0.2");
        compare(readParts().length, 1);
    }

    function test_follows_a_host_that_turns_updates_off() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        ask("off");
        expectVersion(open(), "1.0.0");
        ask("down");
        expectVersion(open(), "1.0.0");
    }

    function test_follows_a_host_that_goes_back() {
        publish("1.0.2");
        expectVersion(open(), "1.0.2");
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        ask("down");
        expectVersion(open(), "1.0.1");
    }

    function test_opens_first_and_checks_later_data() { return getKinds(); }

    function test_opens_first_and_checks_later(row) {
        var options = { loader: { publicKeys: row.keys, waitForCheck: false } };

        publish("1.0.1", row.sign);

        var loader = open(options);

        expectVersion(loader, "1.0.0");
        compare(tests.phases, ["checking", "installed", "ready"]);
        tryCompare(loader, "updateStatus", "available");
        compare(loader.newestVersion, "1.0.1");
        compare(tests.app.saved.otaFailures, "");

        loader.apply();
        expectVersion(loader, "1.0.1");
        compare(loader.updateStatus, "current");
        compare(tests.phases, ["checking", "installed", "ready", "starting", "ready"]);
        compare(tests.app.saved.otaFailures, "");

        readRequests();
        loader = open(options);
        expectVersion(loader, "1.0.1");
        compare(tests.phases, ["checking", "starting", "ready"]);
        tryCompare(loader, "updateStatus", "current");
        compare(readRequests(), ["current.json"]);

        publish("1.0.2", row.sign);
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        compare(loader.item.version, "1.0.1");
        loader.apply();
        expectVersion(loader, "1.0.2");
    }

    function test_apply_goes_back_to_the_installed_version() {
        publish("1.0.1");

        var loader = open();

        expectVersion(loader, "1.0.1");
        ask("off");
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        compare(loader.newestVersion, "1.0.0");
        loader.apply();
        expectVersion(loader, "1.0.0");
        compare(loader.updateStatus, "current");
    }

    function test_version_that_cannot_open_stays_off_the_screen() {
        publish("1.0.1");

        var loader = open();

        expectVersion(loader, "1.0.1");

        var item = loader.item;
        var revision = publish("1.0.2", "&root=" + encodeURIComponent("Gone {}"));

        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        tryCompare(loader, "updateStatus", "failed");
        compare(loader.item, item);
        compare(loader.ready, true);
        compare(tests.app.saved.otaFailures, revision + " 1");
    }

    function test_version_that_cannot_open_leaves_no_files_behind() {
        var body = "readonly property string library: page.item.text; Component.onCompleted: loaded = true; Loader { id: page; source: 'Title.qml' }";

        publish("1.0.1", "&signed");

        var loader = open({ loader: { publicKeys: [Server.key] } });

        expectVersion(loader, "1.0.1");
        publish("1.0.2", "&signed&root=" + encodeURIComponent("Gone {}"));
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        tryCompare(loader, "updateStatus", "failed");

        publish("1.0.3", "&signed&without-parts&library=third&root=" + encodeURIComponent(body));
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        expectVersion(loader, "1.0.3");
        compare(loader.item.library, "third");
    }

    function test_opens_the_version_before_one_that_fails_data() { return [{ tag: "at the start", isApplied: false }, { tag: "after apply()", isApplied: true }]; }

    function test_opens_the_version_before_one_that_fails(row) {
        publish("1.0.1");

        var loader = open();

        expectVersion(loader, "1.0.1");

        var revision = publish("1.0.2", "&root=" + encodeURIComponent("Timer { interval: 20; running: true; onTriggered: root.failed() }"));

        if (row.isApplied) {
            loader.check();
            tryCompare(loader, "updateStatus", "available");
            loader.apply();
            tryCompare(loader, "updateStatus", "failed");
        } else loader = open();

        expectVersion(loader, "1.0.1");
        compare(loader.updateStatus, "failed");
        compare(tests.app.saved.otaFailures, revision + " 1");
        open();
        tryCompare(tests.app.saved, "otaFailures", revision + " 2");
        expectVersion(tests.app.loader, "1.0.1");
        open();
        tryCompare(tests.app.saved, "otaFailures", revision + " 3");
        expectVersion(tests.app.loader, "1.0.1");
        expectVersion(open(), "1.0.1");
        compare(tests.phases, ["checking", "starting", "ready"]);

        publish("1.0.3");
        expectVersion(open(), "1.0.3");
        compare(tests.app.saved.otaFailures, "");
    }

    function test_refuses_data() {
        return [
            { tag: "damaged part", options: "&damaged", keys: [] },
            { tag: "damaged signed part", options: "&damaged&signed", keys: [Server.key] },
            { tag: "parts without a signature", options: "", keys: [Server.key] },
            { tag: "parts for another key", options: "&signed", keys: [Server.otherKey] }
        ];
    }

    function test_refuses(row) {
        publish("1.0.1", row.options);

        var loader = open({ loader: { publicKeys: row.keys } });

        expectVersion(loader, "1.0.0");
        compare(loader.updateStatus, "failed");
        compare(tests.phases, ["checking", "downloading", "installed", "ready"]);
        verify(/^[a-f0-9]+ 1$/.test(tests.app.saved.otaFailures));
        expectVersion(open({ loader: { publicKeys: row.keys } }), "1.0.0");
        expectVersion(open({ loader: { publicKeys: row.keys } }), "1.0.0");
        readRequests();
        expectVersion(open({ loader: { publicKeys: row.keys } }), "1.0.0");
        compare(tests.phases, ["checking", "installed", "ready"]);
        compare(readRequests(), ["current.json"]);
    }

    function test_refused_update_ends_its_requests() {
        publish("1.0.1", "&signed");
        ask("endless");

        var loader = open({ loader: { publicKeys: [Server.key] } });

        tryVerify(function () { return Number(ask("streams")) > 1; });
        expectVersion(loader, "1.0.0");
        tryVerify(function () { return ask("streams") === "0"; });
    }

    // Settings of Qt writes after 500 ms, and an update can stop the app before that.
    function test_writes_the_failure_before_the_update_opens() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");

        var events = [];
        var saved = { otaFailures: "", setValue: function (name, value) { events.push(value.slice(-2)); }, sync: function () { events.push("sync"); } };
        var loader = open({ loader: { settings: saved } });

        loader.phaseChanged.connect(function () { events.push(loader.phase); });
        expectVersion(loader, "1.0.1");
        compare(events, ["starting", " 1", "sync", "ready", "", "sync"]);
    }

    function test_goes_back_with_its_own_libraries_data() { return getKinds(); }

    function test_goes_back_with_its_own_libraries(row) {
        var body = "readonly property string library: page.text; Component.onCompleted: loaded = true; Title { id: page }";

        publish("1.0.1", row.sign + "&library=first&root=" + encodeURIComponent(body));

        var loader = open({ loader: { publicKeys: row.keys } });

        expectVersion(loader, "1.0.1");
        compare(loader.item.library, "first");
        publish("1.0.2", row.sign + "&library=second&root=" + encodeURIComponent(body));
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        expectVersion(loader, "1.0.2");
        compare(loader.item.library, "second");
        loader.item.failed();
        expectVersion(loader, "1.0.1");
        compare(loader.item.library, "first");
    }

    function test_does_not_open_an_update_that_the_host_took_back_data() {
        return [{ tag: "off", version: "" }, { tag: "older", version: "1.0.1" }];
    }

    function test_does_not_open_an_update_that_the_host_took_back(row) {
        publish("1.0.2");
        expectVersion(open(), "1.0.2");
        publish("1.0.3");

        var loader = open();

        expectVersion(loader, "1.0.3");
        if (row.version) publish(row.version);
        else ask("off");
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.item.failed();
        expectVersion(loader, "1.0.0");
    }

    function test_keeps_the_update_before_the_running_one() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        publish("1.0.2");

        var loader = open();

        expectVersion(loader, "1.0.2");
        publish("1.0.3");
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        ask("down");
        loader.item.failed();
        expectVersion(loader, "1.0.1");
    }

    function test_running_update_that_fails_does_not_open_again_data() { return [{ tag: "after an apply() that failed", isApplied: true }, { tag: "during apply()", isApplied: false }]; }

    function test_running_update_that_fails_does_not_open_again(row) {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        publish("1.0.2");

        var loader = open();

        expectVersion(loader, "1.0.2");
        publish("1.0.3", "&root=" + encodeURIComponent("Gone {}"));
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        if (row.isApplied) tryCompare(loader, "updateStatus", "failed");
        loader.item.failed();
        expectVersion(loader, "1.0.1");
    }

    function test_keeps_an_update_that_still_starts() {
        var options = { loader: { waitForCheck: false } };

        publish("1.0.1", "&root=" + encodeURIComponent("Timer { interval: 2000; running: true; onTriggered: root.loaded = true }"));
        tryCompare(open(options), "updateStatus", "available");
        publish("1.0.2");

        var loader = open(options);

        tryCompare(loader, "updateStatus", "available");
        compare(loader.phase, "starting");
        expectVersion(loader, "1.0.1");
        ask("down");
        loader.apply();
        expectVersion(loader, "1.0.2");
        loader.item.failed();
        expectVersion(loader, "1.0.1");
    }

    function test_new_version_of_the_same_files() {
        var later = { loader: { waitForCheck: false } };
        var first = publish("1.0.1");

        expectVersion(open(), "1.0.1");
        compare(publish("1.0.2", "&files=1.0.1"), first);

        var loader = open(later);

        expectVersion(loader, "1.0.1");
        tryCompare(loader, "newestVersion", "1.0.2");
        tryCompare(loader, "updateStatus", "current");
        readRequests();
        expectVersion(open(later), "1.0.2");
        compare(readParts(), []);
    }

    function test_refused_new_version_of_the_same_files() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        publish("1.0.2", "&files=1.0.1&damaged-list");
        expectVersion(open(), "1.0.1");
    }

    function test_applies_an_update_that_the_device_cannot_save() {
        var loader = open({ loader: { waitForCheck: false } });

        tryCompare(loader, "updateStatus", "current");
        expectVersion(loader, "1.0.0");
        publish("1.0.1");
        LocalStorage.openDatabaseSync("quilm org.example.clock", "", "", 0).transaction(function (transaction) {
            transaction.executeSql("DROP TABLE parts");
        });
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        expectVersion(loader, "1.0.1");
    }

    function test_goes_back_between_two_revisions_of_a_version() {
        publish("1.0.2");
        expectVersion(open(), "1.0.2");
        publish("1.0.2", "&more=1");
        expectVersion(open(), "1.0.2");

        var revision = publish("1.0.2");

        expectVersion(open(), "1.0.2");
        ask("down");

        var loader = open();

        expectVersion(loader, "1.0.2");
        loader.item.failed();
        compare(tests.app.saved.otaFailures, revision + " 1");
        // The other revision does not come back.
        expectVersion(loader, "1.0.0");
    }

    function test_opens_the_installed_version_of_another_entry() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        ask("down");

        var entry = String(tests.app.loader.entry).replace("Root.qml", "Other.qml");
        var loader = open({ loader: { entry: entry } });

        // The installed app has no such file.
        tryCompare(loader, "phase", "error");
        compare(tests.phases, ["checking", "starting", "installed", "error"]);
        compare(tests.app.saved.otaFailures, "");
    }

    function test_keeps_the_failures_without_a_network() {
        var body = "&without-parts&root=" + encodeURIComponent("Timer { interval: 20; running: true; onTriggered: root.failed() }");

        publish("1.0.1");
        expectVersion(open(), "1.0.1");

        var revision = publish("1.0.2", body);

        for (var count = 1; count <= 3; count++) {
            open();
            tryCompare(tests.app.saved, "otaFailures", revision + " " + count);
            expectVersion(tests.app.loader, "1.0.1");
        }

        ask("down");
        expectVersion(open(), "1.0.1");
        compare(tests.app.saved.otaFailures, revision + " 3");
    }

    function test_offer_stays_without_a_network() {
        publish("1.0.1");

        var loader = open({ loader: { waitForCheck: false } });

        tryCompare(loader, "updateStatus", "available");
        ask("down");
        loader.check();
        compare(loader.updateStatus, "checking");
        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        expectVersion(loader, "1.0.1");
    }

    function test_removes_the_updates_of_another_channel() {
        publish("1.0.1");
        expectVersion(open(), "1.0.1");
        tests.channel += "-2";
        publish("1.0.2");
        expectVersion(open(), "1.0.2");

        LocalStorage.openDatabaseSync("quilm org.example.clock", "", "", 0).transaction(function (transaction) {
            var rows = transaction.executeSql("SELECT version FROM releases").rows;

            compare(rows.length, 1);
            compare(rows.item(0).version, "1.0.2");
        });
    }

    function test_does_not_open_an_update_of_a_key_that_is_gone() {
        publish("1.0.1", "&signed");
        expectVersion(open({ loader: { publicKeys: [Server.key] } }), "1.0.1");
        ask("down");
        expectVersion(open({ loader: { publicKeys: [Server.otherKey] } }), "1.0.0");
    }

    function test_slow_download_goes_on() {
        publish("1.0.1", "&more=40");
        ask("late");

        // Each part comes in time, and the first 16 together do not.
        var loader = open({ loader: { downloadTimeout: 900 } });

        expectVersion(loader, "1.0.0");
        compare(loader.updateStatus, "downloading");
        tryCompare(loader, "updateStatus", "available");
        compare(tests.app.saved.otaFailures, "");
        loader.apply();
        expectVersion(loader, "1.0.1");
    }

    function test_silent_host_stops_the_download() {
        publish("1.0.1");
        ask("late");

        var loader = open({ loader: { downloadTimeout: 100 } });

        expectVersion(loader, "1.0.0");
        tryCompare(loader, "updateStatus", "failed");
        loader.downloadTimeout = 30000;
        loader.check();
        tryCompare(loader, "updateStatus", "available");
    }

    function test_host_without_parts_data() { return getKinds(); }

    function test_host_without_parts(row) {
        publish("1.0.1", row.sign + "&without-parts");

        var loader = open({ loader: { publicKeys: row.keys } });

        expectVersion(loader, "1.0.1");
        compare(tests.app.saved.otaFailures, "");
    }

    function test_applies_an_update_without_parts_data() { return getKinds(); }

    function test_applies_an_update_without_parts(row) {
        publish("1.0.1", row.sign + "&without-parts");

        var loader = open({ loader: { publicKeys: row.keys, waitForCheck: false } });

        tryCompare(loader, "updateStatus", "available");
        expectVersion(loader, "1.0.0");
        loader.apply();
        expectVersion(loader, "1.0.1");
        compare(loader.updateStatus, "current");

        publish("1.0.2", row.sign + "&without-parts");
        loader.check();
        tryCompare(loader, "updateStatus", "available");
        ask("down");
        loader.apply();
        expectVersion(loader, "1.0.0");
        compare(loader.updateStatus, "failed");
    }

    function test_device_without_a_store_data() { return getKinds(); }

    function test_device_without_a_store(row) {
        publish("1.0.1", row.sign);
        expectVersion(open({ app: "without-store", loader: { publicKeys: row.keys, waitForCheck: false } }), "1.0.1");
    }

    // The host can send an answer that stops the app, so the next start opens what is on the device and asks nothing.
    function test_app_that_ends_during_the_download() {
        var options = { loader: { publicKeys: [Server.key] } };

        publish("1.0.1", "&signed");
        expectVersion(open(options), "1.0.1");
        publish("1.0.2", "&signed");
        ask("late");

        var loader = open(options);

        tryCompare(loader, "phase", "downloading");
        compare(tests.app.saved.otaFailures, "checking ");
        readRequests();
        expectVersion(open(options), "1.0.1");
        // The first app still had requests on their way.
        compare(readRequests().indexOf("current.json"), -1);
        compare(tests.app.saved.otaFailures, "");
        expectVersion(open(options), "1.0.2");
    }
}
