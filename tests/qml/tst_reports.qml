import QtQuick 2.15
import QtTest 1.15
import fbx.application 1.0
import "server.js" as Server

TestCase {
    id: tests

    property var app: null

    readonly property string today: new Date().toISOString().slice(0, 10)

    name: "Reports"

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function open(channel, address, options) {
        var given = options || {};
        var part = Qt.createComponent("../installed/app/main.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        SettingsFile.values = given.saved || {};
        SettingsFile.readyAfterMs = given.readyAfterMs === undefined ? 10 : given.readyAfterMs;
        tests.app = part.createObject(null);
        tests.app.loader.channel = Server.address + "/" + channel + "/";
        tests.app.loader.reports = address;
        for (var name in given.loader) tests.app.loader[name] = given.loader[name];
        tests.app.loader.start();

        return tests.app.loader;
    }

    function addressOf(name) { return Server.address + "/reports/" + name + "/"; }

    function readReports(name) {
        var request = new XMLHttpRequest();

        request.open("GET", tests.addressOf(name));
        request.send();
        tryCompare(request, "readyState", XMLHttpRequest.DONE);

        return JSON.parse(request.responseText);
    }

    function listOutcomes(name) {
        return tests.readReports(name).map(function (report) { return report.version + ":" + report.outcome; }).sort();
    }

    function expectRecord(parts) {
        tryVerify(function () { return tests.app.saved.otaReports.split(" ").length === parts.length + 1; });

        var record = tests.app.saved.otaReports.split(" ");

        compare(record[0], tests.today);
        compare(record.slice(1).sort(), parts);
    }

    function test_opened() {
        var loader = open("newer", addressOf("opened"));

        expectRecord(["1.0.1:opened"]);
        compare(loader.isUpdate, true);
        compare(readReports("opened"), [{ id: "org.example.clock", api: 1, version: "1.0.1", outcome: "opened" }]);
    }

    function test_address_that_moved() {
        open("newer", Server.address + "/moved/reports/moved/");
        expectRecord(["1.0.1:opened"]);
        compare(listOutcomes("moved"), ["1.0.1:opened"]);
    }

    function test_installed_version() {
        open("gone", addressOf("installed"));
        expectRecord(["1.0.0:opened"]);
        compare(listOutcomes("installed"), ["1.0.0:opened"]);
    }

    function test_failed_data() { return [{ tag: "broken" }, { tag: "reports-failure" }, { tag: "cannot-create" }]; }

    function test_failed(row) {
        var loader = open(row.tag, addressOf(row.tag));

        expectRecord(["1.0.0:opened", "1.0.1:failed"]);
        compare(loader.ready, true);
        compare(listOutcomes(row.tag), ["1.0.0:opened", "1.0.1:failed"]);
    }

    function test_version_that_failed_three_times() {
        open("newer", addressOf("blocked"), { saved: { otaFailures: Server.revision + " 3" } });
        expectRecord(["1.0.0:opened", "1.0.1:failed"]);
        compare(listOutcomes("blocked"), ["1.0.0:opened", "1.0.1:failed"]);
    }

    function test_once_a_day() {
        open("newer", addressOf("repeated"));
        expectRecord(["1.0.1:opened"]);

        var saved = { otaReports: tests.app.saved.otaReports };

        cleanup();
        tryCompare(open("newer", addressOf("repeated"), { saved: saved }), "ready", true);
        wait(200);
        compare(listOutcomes("repeated"), ["1.0.1:opened"]);
    }

    function test_once_for_two_revisions_of_a_version() {
        var loader = open("same-fails-late", addressOf("silent-twice"), { loader: { revision: "fedcba9876543210" } });

        tryCompare(loader, "isUpdate", true);
        tryVerify(function () { return loader.ready && !loader.isUpdate; });
        wait(200);
        compare(listOutcomes("silent-twice"), ["1.0.0:failed", "1.0.0:opened"]);
    }

    function test_again_on_another_day() {
        open("newer", addressOf("next-day"), { saved: { otaReports: "2026-01-31 1.0.1:opened 1.0.0:opened" } });
        expectRecord(["1.0.1:opened"]);
        compare(listOutcomes("next-day"), ["1.0.1:opened"]);
    }

    function test_late_settings() {
        var loader = open("gone", addressOf("late"), { readyAfterMs: 400 });

        tryCompare(loader, "ready", true);
        compare(tests.app.saved.otaReports, "");
        expectRecord(["1.0.0:opened"]);
        compare(listOutcomes("late"), ["1.0.0:opened"]);
    }

    function test_large_answer() {
        var loader = open("newer", addressOf("large"));

        tryCompare(loader, "ready", true);
        tryVerify(function () { return tests.readReports("large").pop() === "sent"; }, 30000);
        compare(tests.app.saved.otaReports, "");
    }

    function test_no_report_data() {
        return [
            { tag: "off", address: "" },
            { tag: "not-https", address: "http://dash.example.org/reports/clock/" },
            { tag: "no-property", loader: { reportsProperty: "absent" } },
            { tag: "refused" },
            { tag: "silent" },
            { tag: "no-server", address: "http://127.0.0.1:9/reports/clock/" }
        ];
    }

    function test_no_report(row) {
        var loader = open("newer", row.address === undefined ? addressOf(row.tag) : row.address, { loader: row.loader });

        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, true);
        wait(200);
        compare(loader.ready, true);
        compare(tests.app.saved.otaReports, "");
        compare(tests.app.saved.otaFailures, "");
        compare(readReports(row.tag).length, row.tag === "refused" || row.tag === "silent" ? 1 : 0);
    }
}
