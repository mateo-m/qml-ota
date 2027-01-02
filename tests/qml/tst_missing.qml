import QtQuick 2.15
import "server.js" as Server

// A test device whose host answers only a part of the questions.
RolloutCase {
    id: tests

    applicationId: "org.example.missing"
    name: "MissingAnswers"

    function test_missing_answer_data() {
        return getWays().map(function (way) {
            return Object.assign({}, way, { tag: "list, " + way.tag, path: "devices.json", status: way.sign === "" ? 503 : 429 });
        }).concat(getWays().slice(0, 4).map(function (way) {
            return Object.assign({}, way, { tag: "other channel, " + way.tag, path: "current.json", status: 503 });
        }));
    }

    function test_missing_answer(row) {
        var beta = tests.channel + "-beta";
        var isOther = row.path === "current.json";
        var broken = isOther ? beta : tests.channel;
        var test = publish("1.1.0", row.sign, beta);

        if (!isOther) publish("1.1.0", row.sign);
        offer(publish("1.0.1", row.sign));
        tests.device.otaDevice = "ACDE3467 shown";
        assign(isOther ? { channel: Server.address + "/" + beta + "/" } : test);

        ask("down?path=" + row.path + "&status=" + row.status, broken);
        // Nothing on the device is for it yet, so the version for all devices is better than none.
        expectVersion(open(row), "1.0.1");
        ask("up", broken);
        expectVersion(open(row), "1.1.0");

        ask("down?path=" + row.path + "&status=" + row.status, broken);
        expectVersion(open(row), row.loader.keep ? "1.1.0" : "1.0.1");

        if (row.loader.keep) {
            ask("off");
            expectVersion(open(row), "1.1.0");
            compare(tests.app.loader.updateStatus, "failed");
            compare(tests.app.loader.isUpToDate, false);
        }

        readRequests(broken);
        ask("up", broken);
        expectVersion(open(row), "1.1.0");
        if (row.loader.keep) verify(readRequests(broken).every(function (path) { return path === "current.json" || path === "devices.json"; }));
    }

    function test_missing_list_keeps_the_failures_data() { return getWays(); }

    function test_missing_list_keeps_the_failures(row) {
        var broken = publish("1.1.0", row.sign + tests.fails);

        offer(publish("1.0.1", row.sign));
        tests.device.otaDevice = "ACDE3467 shown";
        assign(broken);
        openThreeTimes(row, broken);
        offer(publish("1.0.2", row.sign));
        ask("down?path=devices.json");
        expectVersion(open(row), row.loader.keep ? "1.0.1" : "1.0.2");
        compare(tests.device.otaFailures, broken.revision + " 3");
    }

    function test_silent_other_channel_data() {
        return getWays().slice(0, 4).concat([{ tag: "without parts", sign: "&without-parts", loader: { keep: true } }]);
    }

    function test_silent_other_channel(row) {
        var beta = tests.channel + "-beta";
        var test = publish("1.1.0", row.sign, beta);

        offer(publish("1.0.1", row.sign.replace("&without-parts", "")));
        tests.device.otaDevice = "ACDE3467 shown";
        assign({ channel: Server.address + "/" + beta + "/" });
        ask("down?status=0&path=" + test.revision + (row.sign === "&without-parts" ? "/" : ""), beta);

        var loader = open(row, { downloadTimeout: 500 });

        tryCompare(loader, "ready", true);

        if (row.loader.keep && row.sign !== "&without-parts") {
            // The slow download can still go on, so the other version comes after it.
            compare(loader.isUpdate, false);
            tryCompare(loader, "updateStatus", "available");
            compare(loader.newestVersion, "1.0.1");
        } else compare(loader.item.version, "1.0.1");
    }
}
