import QtQuick 2.15
import QtTest 1.15
import "../installed/app/ota"
import "../installed/app/ota/release.js" as Release
import "server.js" as Server

RolloutCase {
    id: tests

    applicationId: "org.example.devices"
    name: "Devices"

    Component {
        id: checks

        UpdateCheck {
            applicationId: tests.applicationId
            version: "1.0.0"
            channel: Server.address + "/" + tests.channel + "/"
        }
    }

    function test_code_data() {
        return [
            { tag: "new", saved: "", isSame: false },
            { tag: "damaged", saved: "ACDE34", isSame: false },
            { tag: "known", saved: "ACDE3467", isSame: true }
        ];
    }

    function test_code(row) {
        offer(publish("1.0.1"));
        tests.device.otaDevice = row.saved;

        var loader = open({});

        expectVersion(loader, "1.0.1");

        var code = tests.device.otaDevice;

        compare(Release.readCode(code), code);
        compare(code === row.saved, row.isSame);
        compare(loader.deviceCode, "");
        expectVersion(open({}), "1.0.1");
        compare(tests.device.otaDevice, code);
        compare(readRequests().indexOf("devices.json"), -1);

        tests.app.loader.showDeviceCode();
        compare(tests.app.loader.deviceCode, code);
        compare(tests.device.otaDevice, code + " shown");
        expectVersion(open({}), "1.0.1");
        compare(tests.app.loader.deviceCode, code);
        // The log of the server has each address that is not just the time of the check.
        compare(readRequests().filter(function (path) { return path.indexOf("json") !== -1; }), ["current.json", "devices.json"]);
    }

    function test_code_of_an_app_without_updates() {
        var loader = open({}, { channel: "" });

        expectVersion(loader, "1.0.0");
        compare(tests.device.otaDevice, "");
        loader.showDeviceCode();
        compare(loader.deviceCode.length, 8);
    }

    function test_version_for_a_device_data() { return getWays(); }

    function test_version_for_a_device(row) {
        var stable = publish("1.0.2", row.sign);
        var higher = publish("1.1.0", row.sign);
        var lower = publish("1.0.1", row.sign);

        offer(stable);
        tests.device.otaDevice = "ACDE3467 shown";
        assign(higher);
        expectVersion(open(row), "1.1.0");
        assign(lower);
        expectVersion(open(row), "1.0.1");
        write("devices.json", { devices: {} });
        expectVersion(open(row), "1.0.2");
        assign(higher);
        ask("off");
        expectVersion(open(row), "1.1.0");
        // The installed version stays the lowest one, so this has no effect.
        offer(stable);
        assign({ version: "0.9.0", revision: "fedcba9876543210" });
        expectVersion(open(row), "1.0.2");
    }

    function test_version_for_a_device_that_fails_data() { return getWays(); }

    function test_version_for_a_device_that_fails(row) {
        var stable = publish("1.0.1", row.sign);
        var broken = publish("1.1.0", row.sign + tests.fails);

        offer(stable);
        tests.device.otaDevice = "ACDE3467 shown";
        assign(broken);
        openThreeTimes(row, broken);
        expectVersion(open(row), "1.0.1");
        compare(tests.device.otaFailures, broken.revision + " 3");
    }

    function test_channel_for_a_device_data() { return getWays(); }

    function test_channel_for_a_device(row) {
        var beta = tests.channel + "-beta";
        var stable = publish("1.0.1", row.sign);

        offer(stable);
        publish("1.1.0", row.sign, beta);
        tests.device.otaDevice = "ACDE3467 shown";
        assign({ channel: Server.address + "/" + beta + "/" });
        expectVersion(open(row), "1.1.0");
        // The other channel can have test devices of its own, and they do not count here.
        compare(readRequests(beta).filter(function (path) { return path === "devices.json"; }), []);
        publish("1.1.1", row.sign, beta);
        expectVersion(open(row), "1.1.1");

        if (row.loader.keep) {
            ask("down");
            ask("down", beta);
            expectVersion(open(row), "1.1.1");
            ask("up");
            ask("up", beta);
        }

        ask("off", beta);
        expectVersion(open(row), "1.0.1");
        publish("1.1.2", row.sign, beta);
        expectVersion(open(row), "1.1.2");
        write("devices.json", { devices: {} });
        expectVersion(open(row), "1.0.1");
    }

    function test_damaged_list_of_devices_data() {
        return [
            { tag: "page", text: "<!doctype html>" },
            { tag: "null", text: "null" },
            { tag: "devices in a text", text: JSON.stringify({ id: tests.applicationId, api: 1, devices: "ACDE3467" }) },
            { tag: "another app", text: JSON.stringify({ id: "org.example.other", api: 1, devices: { ACDE3467: { version: "1.1.0", revision: "fedcba9876543210" } } }) },
            { tag: "absent" }
        ];
    }

    function test_damaged_list_of_devices(row) {
        offer(publish("1.0.1"));
        if (row.text !== undefined) write("devices.json", row.text);
        tests.device.otaDevice = "ACDE3467 shown";
        expectVersion(open({}), "1.0.1");
    }

    // Some hosts answer with such a status when there is no file.
    function test_forbidden_list_of_devices_data() { return getWays(); }

    function test_forbidden_list_of_devices(row) {
        offer(publish("1.0.1", row.sign));
        tests.device.otaDevice = "ACDE3467 shown";
        ask("down?path=devices.json&status=403");
        expectVersion(open(row), "1.0.1");
        offer(publish("1.0.2", row.sign));
        expectVersion(open(row), "1.0.2");
    }

    function test_same_files_in_the_other_channel_data() { return getWays(); }

    function test_same_files_in_the_other_channel(row) {
        var beta = tests.channel + "-beta";
        var stable = publish("1.1.0", row.sign + "&files=same");

        compare(publish("0.9.0", row.sign + "&files=same", beta).revision, stable.revision);
        offer(stable);
        tests.device.otaDevice = "ACDE3467 shown";
        assign({ channel: Server.address + "/" + beta + "/" });
        expectVersion(open(row), "1.1.0");
    }

    function test_download_that_fails_before_a_broken_version() {
        var beta = tests.channel + "-beta";
        var broken = publish("1.1.0", "", beta);
        // The last one, because a later version would repair the damaged part that both share.
        var refused = publish("1.1.1", "&damaged", beta);

        offer(publish("1.0.1"));
        write("current.json", Object.assign({}, broken, { rollout: Object.assign({ share: 30 }, refused) }), beta);
        createDevice(refused, 30, true);
        tests.device.otaDevice += " shown";
        tests.device.otaFailures = broken.revision + " 3";
        assign({ channel: Server.address + "/" + beta + "/" });

        var loader = open({ loader: { keep: true, waitForCheck: false } });

        tryCompare(loader, "updateStatus", "available");
        compare(loader.newestVersion, "1.0.1");
    }

    // One time limit counts for all the questions of a check.
    function test_silent_list_of_devices_data() { return [{ tag: "unsigned", keys: [], expected: "" }, { tag: "signed", keys: [Server.key], expected: "checking " }]; }

    function test_silent_list_of_devices(row) {
        tests.device.otaDevice = "ACDE3467 shown";

        var start = Date.now();
        var loader = open({}, { publicKeys: row.keys, checkTimeout: 1000, applicationId: "org.example.clock", channel: Server.address + "/devices-silent/" });

        tryCompare(loader, "ready", true);
        verify(Date.now() - start < 1350, Date.now() - start);
        compare(loader.item.version, "1.0.1");
        compare(tests.device.otaFailures, row.expected);
    }

    function test_check_data() {
        return [
            { tag: "chosen", isChosen: true, status: "available", newest: "1.1.0" },
            { tag: "not chosen", isChosen: false, status: "current", newest: "" },
            { tag: "without the settings", isChosen: true, isBare: true, status: "current", newest: "" }
        ];
    }

    function test_check(row) {
        var rollout = publish("1.1.0");

        offer({ version: "0.0.0", revision: tests.none }, rollout, 30);
        createDevice(rollout, 30, row.isChosen);

        var check = createTemporaryObject(checks, tests, { settings: row.isBare ? null : tests.device });

        check.start();
        tryCompare(check, "status", row.status);
        compare(check.newestVersion, row.newest);
    }

    function test_check_passes_over_a_version_below_the_installed_one() {
        var rollout = publish("1.0.1");

        offer(publish("1.0.3"), rollout, 30);
        createDevice(rollout, 30, true);

        var check = createTemporaryObject(checks, tests, { settings: tests.device, version: "1.0.2" });

        check.start();
        tryCompare(check, "status", "available");
        compare(check.newestVersion, "1.0.3");
    }

    function test_check_without_the_list_of_devices() {
        offer(publish("1.0.0"));
        tests.device.otaDevice = "ACDE3467 shown";
        ask("down?path=devices.json");

        var check = createTemporaryObject(checks, tests, { settings: tests.device });

        check.start();
        tryCompare(check, "status", "failed");
        offer(publish("1.0.1"));
        check.start();
        tryCompare(check, "status", "available");
    }

    function test_check_of_a_test_device() {
        offer(publish("1.0.1"));
        tests.device.otaDevice = "ACDE3467 shown";
        assign({ version: "1.1.0", revision: "fedcba9876543210" });

        var check = createTemporaryObject(checks, tests, { settings: tests.device });

        check.start();
        tryCompare(check, "status", "available");
        compare(check.newestVersion, "1.1.0");
    }
}
