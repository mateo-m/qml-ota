import QtQuick 2.15
import QtTest 1.15
import "../installed/app/ota"
import "server.js" as Server

TestCase {
    id: tests

    name: "UpdateCheck"

    Component {
        id: parts

        UpdateCheck {
            applicationId: "org.example.clock"
            version: "1.0.0"
        }
    }

    SignalSpy {
        id: changes

        signalName: "statusChanged"
    }

    function open(channel, properties) {
        var check = createTemporaryObject(parts, tests, Object.assign({ channel: Server.address + "/" + channel + "/" }, properties));

        changes.target = check;
        changes.clear();

        return check;
    }

    function test_states_data() {
        return [
            { tag: "newer", status: "available", newest: "1.0.1" },
            { tag: "content-hash", status: "available", newest: "1.0.1" },
            { tag: "two-digits", properties: { version: "1.0.9" }, status: "available", newest: "1.0.10" },
            { tag: "older", status: "current" },
            { tag: "same", status: "current" },
            { tag: "same", properties: { revision: "fedcba9876543210" }, status: "available", newest: "1.0.0" },
            { tag: "same", properties: { revision: Server.revision }, status: "current" },
            { tag: "gone", status: "failed" },
            { tag: "empty", status: "failed" },
            { tag: "page", status: "failed" },
            { tag: "nothing", status: "failed" },
            { tag: "wrong-id", status: "failed" },
            { tag: "wrong-api", status: "failed" },
            { tag: "wrong-version", status: "failed" },
            { tag: "version-in-list", status: "failed" },
            { tag: "wrong-revision", status: "failed" },
            { tag: "revision-in-list", status: "failed" },
            { tag: "short-revision", status: "failed" },
            { tag: "long-revision", status: "failed" },
            { tag: "too-long", status: "failed" }
        ];
    }

    function test_states(row) {
        var check = open(row.tag, row.properties);

        compare(check.status, "idle");
        check.start();
        compare(check.status, "checking");
        tryCompare(check, "status", row.status);
        compare(check.newestVersion, row.newest || "");
    }

    function test_silent_server() {
        var check = open("silent", { timeout: 200 });

        check.start();
        tryCompare(check, "status", "failed");
    }

    function test_answer_after_the_time_limit() {
        var check = open("late", { timeout: 100 });

        check.start();
        tryCompare(check, "status", "failed");
        wait(600);
        compare(check.status, "failed");
        compare(changes.count, 2);
    }

    function test_start_during_a_check() {
        var check = open("newer");

        check.start();
        check.start();
        tryCompare(check, "status", "available");
        wait(100);
        compare(changes.count, 2);
    }

    function test_second_check() {
        var check = open("newer");

        check.start();
        tryCompare(check, "status", "available");
        check.channel = Server.address + "/gone/";
        check.start();
        tryCompare(check, "status", "failed");
        compare(check.newestVersion, "");
    }
}
