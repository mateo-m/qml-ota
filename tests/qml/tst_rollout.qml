import QtQuick 2.15
import QtTest 1.15
import "../installed/app/ota/release.js" as Release
import "server.js" as Server

RolloutCase {
    id: tests

    applicationId: "org.example.rollout"
    name: "Rollout"

    Component {
        id: settingsWithoutDevice

        QtObject { property string otaFailures }
    }

    function test_part_of_the_devices_data() { return getWays(); }

    function test_part_of_the_devices(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign);

        offer(stable, rollout, 30);
        createDevice(rollout, 30, true);
        expectVersion(open(row), "1.1.0");
        compare(tests.device.otaFailures, "");
        close();
        clear();
        createDevice(rollout, 30, false);
        readRequests();
        expectVersion(open(row), "1.0.1");
        verify(readRequests().every(function (path) { return path.indexOf(rollout.revision) === -1 && path !== "devices.json"; }));
    }

    function test_share_data() { return getWays(); }

    function test_share(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign);

        createDevice(rollout, 30, false);
        while (Release.getGroup(tests.device.otaDevice, rollout.revision) >= 60) createDevice(rollout, 30, false);

        offer(stable, rollout, 30);
        expectVersion(open(row), "1.0.1");
        offer(stable, rollout, 60);
        expectVersion(open(row), "1.1.0");
        offer(stable, rollout, 99);
        expectVersion(open(row), "1.1.0");
        offer(stable, rollout, 30);
        expectVersion(open(row), "1.0.1");
        offer(stable, rollout, 60);
        expectVersion(open(row), "1.1.0");
        offer(stable);
        expectVersion(open(row), "1.0.1");
        offer(rollout);
        expectVersion(open(row), "1.1.0");
    }

    function test_host_that_is_down_data() { return getWays().slice(2); }

    function test_host_that_is_down(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign);

        createDevice(rollout, 30, true);
        offer(stable);
        expectVersion(open(row), "1.0.1");
        offer(stable, rollout, 30);
        expectVersion(open(row), "1.1.0");
        ask("down");
        expectVersion(open(row), "1.1.0");
        ask("up");
        offer(stable);
        expectVersion(open(row), "1.0.1");
        ask("down");
        expectVersion(open(row), "1.0.1");
    }

    function test_rollout_that_fails_data() { return getWays(); }

    function test_rollout_that_fails(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign + tests.fails);

        createDevice(rollout, 30, true);
        offer(stable, rollout, 30);

        openThreeTimes(row, rollout);

        readRequests();
        expectVersion(open(row), "1.0.1");
        verify(readRequests().every(function (path) { return path.indexOf(rollout.revision) === -1; }));
        compare(tests.device.otaFailures, rollout.revision + " 3");
        if (row.loader.keep) compare(tests.app.loader.updateStatus, "current");

        var next = publish("1.1.1", row.sign);

        while (Release.getGroup(tests.device.otaDevice, next.revision) >= 30) next = publish("1.1.1", row.sign + "&more=" + Math.round(Math.random() * 9) + "&library=" + Math.random());
        offer(stable, next, 30);
        expectVersion(open(row), "1.1.1");
        compare(tests.device.otaFailures, "");
    }

    function test_rollout_that_fails_after_the_start_data() { return getWays().slice(4); }

    function test_rollout_that_fails_after_the_start(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign + tests.fails);

        createDevice(rollout, 30, true);
        offer(stable, rollout, 30);

        var loader = open(row);

        tryCompare(loader, "updateStatus", "available");
        loader.apply();
        tryCompare(loader, "newestVersion", "1.0.1");
        tryVerify(function () { return loader.ready && loader.updateStatus === "available"; });
        ask("down");
        expectVersion(open(row), "1.0.1");
    }

    // A rollout can also take a part of the devices back to a lower version.
    function test_lower_version_that_fails_data() { return getWays().slice(2, 4); }

    function test_lower_version_that_fails(row) {
        var stable = publish("1.0.2", row.sign);
        var rollout = publish("1.0.1", row.sign + tests.fails);

        createDevice(rollout, 30, true);
        offer(stable);
        expectVersion(open(row), "1.0.2");
        offer(stable, rollout, 30);
        readRequests();
        expectVersion(open(row), "1.0.2");
        compare(tests.device.otaFailures, rollout.revision + " 1");
        verify(readRequests().every(function (path) { return path.indexOf(stable.revision) === -1; }));
    }

    // A download in the background does not count as a failure, so the stable version has to come at once.
    function test_rollout_that_the_launcher_refuses_data() { return getWays().filter(function (way) { return way.sign !== ""; }); }

    function test_rollout_that_the_launcher_refuses(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0");

        createDevice(rollout, 30, true);
        offer(stable, rollout, 30);

        var loader = open(row);

        expectVersion(loader, "1.0.1");
        if (loader.keep) compare(loader.updateStatus, "current");
    }

    // With a stopped host, the stable version would only wait for another time limit.
    function test_rollout_from_a_host_that_stops() {
        var rollout = { version: "1.1.0", revision: "fedcba9876543210" };

        createDevice(rollout, 30, true);

        var loader = open({ loader: { publicKeys: [Server.key] } }, { downloadTimeout: 300, settingsTimeout: 60000, channel: Server.address + "/rollout-silent/", applicationId: "org.example.clock" });

        tryCompare(loader, "phase", "downloading");

        var start = Date.now();

        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
        verify(Date.now() - start < 600);
    }

    function test_no_stable_version_data() { return getWays(); }

    function test_no_stable_version(row) {
        var rollout = publish("1.1.0", row.sign);

        offer({ version: "0.0.0", revision: tests.none }, rollout, 30);
        createDevice(rollout, 30, true);
        expectVersion(open(row), "1.1.0");
        close();
        clear();
        createDevice(rollout, 30, false);
        readRequests();
        expectVersion(open(row), "1.0.0");
        compare(tests.app.loader.isUpToDate, true);
        compare(readRequests(), ["current.json"]);
        // Here 0.0.0 is the installed version, and another revision of the same version is an update.
        expectVersionOfTheZeroApp(row);
    }

    function expectVersionOfTheZeroApp(row) {
        var loader = open(row, { version: "0.0.0", revision: "fedcba9876543210" });

        tryCompare(loader, "ready", true);
        tryCompare(loader, "isUpToDate", true);
        compare(loader.isUpdate, false);
        compare(readRequests(), ["current.json"]);
    }

    function test_settings_that_come_late() {
        var stable = publish("1.0.1");
        var rollout = publish("1.1.0");

        offer(stable, rollout, 30);
        createDevice(rollout, 30, true);

        var loader = open({}, { settingsReady: false });

        wait(200);
        compare(loader.phase, "checking");
        loader.settingsReady = true;
        expectVersion(loader, "1.1.0");
    }

    function test_settings_object_that_comes_late_data() { return getWays(); }

    function test_settings_object_that_comes_late(row) {
        var rollout = publish("1.1.0", row.sign);

        offer({ version: "0.0.0", revision: tests.none }, rollout, 30);
        createDevice(rollout, 30, true);

        var loader = open(row, { settings: null, settingsReady: false });

        wait(200);
        compare(loader.phase, "checking");
        loader.settings = tests.device;
        loader.settingsReady = true;
        expectVersion(loader, "1.1.0");
    }

    function test_settings_without_the_property_data() { return getWays(); }

    function test_settings_without_the_property(row) {
        var stable = publish("1.0.1", row.sign);
        var rollout = publish("1.1.0", row.sign);

        offer(stable, rollout, 99);
        tests.device = createTemporaryObject(settingsWithoutDevice, tests);

        var loader = open(row);

        expectVersion(loader, "1.0.1");
        ignoreWarning(/no device code/);
        loader.showDeviceCode();
        compare(loader.deviceCode, "");
        compare(tests.device.otaDevice, undefined);
    }
}
