import QtQuick 2.15
import QtTest 1.15
import "../installed/app/ota/release.js" as Release

TestCase {
    name: "Release"

    function test_channels_data() {
        return [
            { tag: "https://apps.example.org/clock/1/", isChannel: true },
            { tag: "https://apps.example.org:8443/clock/1/", isChannel: true },
            { tag: "https://Apps.Example.org/Clock_1/v1.0/", isChannel: true },
            { tag: "http://127.0.0.1:8000/clock/", isChannel: true },
            { tag: "http://localhost/clock/", isChannel: true },
            { tag: "http://[::1]:8000/clock/", isChannel: true },
            { tag: "https://[2001:db8::8]:8443/clock/", isChannel: true },
            { tag: "https://apps.example.org/~clock/1/", isChannel: true },
            { tag: "", isChannel: false },
            { tag: "https://apps.example.org/clock/1", isChannel: false },
            { tag: "https://apps.example.org/../clock/", isChannel: false },
            { tag: "https://apps.example.org/clock/?a=/", isChannel: false },
            { tag: "https://apps.example.org/%2e%2e/", isChannel: false },
            { tag: "https://user@apps.example.org/clock/", isChannel: false },
            { tag: "http://apps.example.org/clock/", isChannel: false },
            { tag: "http://127.0.0.1.example.org/clock/", isChannel: false },
            { tag: "http://localhost.example.org/clock/", isChannel: false },
            { tag: "file:///clock/", isChannel: false }
        ];
    }

    function test_channels(row) { compare(Release.isChannel(row.tag), row.isChannel); }

    function test_answers_data() {
        var numbers = "0123456789abcdef";
        var longest = numbers + numbers + numbers + numbers;

        return [
            { tag: "the example of the Wiki", change: {}, isRight: true },
            { tag: "another field", change: { notes: "New hands" }, isRight: true },
            { tag: "16 characters", change: { revision: numbers }, isRight: true },
            { tag: "64 characters", change: { revision: longest }, isRight: true },
            { tag: "15 characters", change: { revision: numbers.slice(1) }, isRight: false },
            { tag: "65 characters", change: { revision: longest + "0" }, isRight: false },
            { tag: "capitals", change: { revision: numbers.toUpperCase() }, isRight: false },
            { tag: "numbers of 5 digits", change: { version: "12345.12345.12345" }, isRight: true },
            { tag: "a number of 6 digits", change: { version: "1.0.123456" }, isRight: false },
            { tag: "two numbers", change: { version: "1.0" }, isRight: false },
            { tag: "another version of the protocol", change: { api: 2 }, isRight: false },
            { tag: "another app", change: { id: "org.example.other" }, isRight: false },
            { tag: "1024 characters", length: 1024, change: {}, isRight: true },
            { tag: "1025 characters", length: 1025, change: {}, isRight: false }
        ];
    }

    function test_answers(row) {
        var example = { id: "org.example.clock", api: 1, version: "1.0.1", revision: "0123456789abcdef01234567" };
        var answer = Object.assign({}, example, row.change);
        var text = JSON.stringify(answer);

        while (text.length < (row.length || 0)) text += " ";
        compare(Release.parse(text, "org.example.clock", ""), row.isRight ? [{ version: answer.version, revision: answer.revision }] : null);
    }

    function test_rollout_data() {
        var stable = { version: "1.0.1", revision: "0123456789abcdef" };
        var rollout = { version: "1.1.0", revision: "fedcba9876543210", share: 99 };
        var code = "ACDE3467";
        var group = Release.getGroup(code, rollout.revision);
        var none = { version: "0.0.0", revision: "0000000000000000" };

        function change(values) { return Object.assign({}, rollout, values); }

        return [
            { tag: "in the group", code: code, rollout: change({ share: group + 1 }), versions: ["1.1.0", "1.0.1"] },
            { tag: "not in the group", code: code, rollout: change({ share: group }), versions: ["1.0.1"] },
            { tag: "no code", code: "", rollout: rollout, versions: ["1.0.1"] },
            { tag: "share 0", code: code, rollout: change({ share: 0 }), versions: ["1.0.1"] },
            { tag: "share 100", code: code, rollout: change({ share: 100 }), versions: ["1.0.1"] },
            { tag: "share as text", code: code, rollout: change({ share: "99" }), versions: ["1.0.1"] },
            { tag: "share with a fraction", code: code, rollout: change({ share: 98.5 }), versions: ["1.0.1"] },
            { tag: "no share", code: code, rollout: change({ share: undefined }), versions: ["1.0.1"] },
            { tag: "wrong version", code: code, rollout: change({ version: "1.1" }), versions: ["1.0.1"] },
            { tag: "wrong revision", code: code, rollout: change({ revision: "../0123456789abcdef" }), versions: ["1.0.1"] },
            { tag: "text", code: code, rollout: "1.1.0", versions: ["1.0.1"] },
            { tag: "null", code: code, rollout: null, versions: ["1.0.1"] },
            { tag: "no stable version", code: code, stable: none, rollout: change({ share: group + 1 }), versions: ["1.1.0"] },
            { tag: "no stable version and not in the group", code: code, stable: none, rollout: change({ share: group }), versions: [] },
            { tag: "the stable version again", code: code, rollout: change(stable), versions: ["1.0.1"] },
            { tag: "the stable files as another version", code: code, rollout: change({ revision: stable.revision }), versions: ["1.1.0", "1.0.1"] }
        ].map(function (row) { return Object.assign({ stable: stable }, row); });
    }

    function test_rollout(row) {
        var text = JSON.stringify(Object.assign({ id: "org.example.clock", api: 1 }, row.stable, { rollout: row.rollout }));

        compare(Release.parse(text, "org.example.clock", row.code).map(function (release) { return release.version; }), row.versions);
    }

    // Another group in another version of Qt, or of the launcher, would take a version away from a device that has it.
    function test_group_stays_the_same_data() {
        return [
            { tag: "first", code: "ACDE3467", revision: "0123456789abcdef", group: 72 },
            { tag: "another revision", code: "ACDE3467", revision: "0123456789abcdee", group: 55 },
            { tag: "another device", code: "ACDE3469", revision: "0123456789abcdef", group: 35 },
            { tag: "64 characters", code: "YYYY9999", revision: new Array(65).join("f"), group: 66 }
        ];
    }

    function test_group_stays_the_same(row) { compare(Release.getGroup(row.code, row.revision), row.group); }

    function test_groups_are_even() {
        var tens = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        var twice = 0;

        for (var index = 0; index < 20000; index++) {
            var code = Release.createCode();
            var group = Release.getGroup(code, "0123456789abcdef");

            tens[Math.floor(group / 10)] += 1;
            if (group < 10 && Release.getGroup(code, "fedcba9876543210") < 10) twice += 1;
        }

        // 2000 for each on average. The limits are more than 7 standard deviations away.
        verify(tens.every(function (count) { return count > 1700 && count < 2300; }), tens);
        // A tenth of the first tenth, so the same devices are not first again.
        verify(twice > 100 && twice < 310, twice);
    }

    function test_codes_data() {
        return [
            { tag: "ACDE3467", code: "ACDE3467", isShown: false },
            { tag: "ACDE3467 shown", code: "ACDE3467", isShown: true },
            { tag: "", code: "", isShown: false },
            { tag: "ACDE346", code: "", isShown: false },
            { tag: "ACDE34679", code: "", isShown: false },
            { tag: "acde3467", code: "", isShown: false },
            { tag: "ACDE3460", code: "", isShown: false },
            { tag: "ACDE3467 other", code: "", isShown: false }
        ];
    }

    function test_codes(row) {
        compare(Release.readCode(row.tag), row.code);
        compare(Release.isTestDevice(row.tag), row.isShown);
    }

    function test_new_code() {
        var code = Release.createCode();

        compare(Release.readCode(code), code);
        verify(Release.createCode() !== code);
    }

    function test_devices_data() {
        var version = { version: "1.1.0", revision: "0123456789abcdef" };
        var channel = { channel: "https://apps.example.org/clock/beta/" };

        return [
            { tag: "version", device: version, expected: version },
            { tag: "channel", device: channel, expected: channel },
            { tag: "another code", code: "ACDE3469", device: version, expected: null },
            { tag: "another app", file: { id: "org.example.other" }, device: version, expected: null },
            { tag: "another version of the protocol", file: { api: 2 }, device: version, expected: null },
            { tag: "no devices", file: { devices: undefined }, device: version, expected: null },
            { tag: "channel without encryption", device: { channel: "http://apps.example.org/clock/beta/" }, expected: null },
            { tag: "channel with a query", device: { channel: "https://apps.example.org/clock/?a=/" }, expected: null },
            { tag: "channel in a list", device: { channel: [channel.channel] }, expected: null },
            { tag: "wrong revision", device: { version: "1.1.0", revision: "../0123456789abcdef" }, expected: null },
            { tag: "null", device: null, expected: null },
            { tag: "64 KB", length: 65536, device: version, expected: version },
            { tag: "more than 64 KB", length: 65537, device: version, expected: null }
        ];
    }

    function test_devices(row) {
        var devices = {};

        devices[row.code || "ACDE3467"] = row.device;

        var text = JSON.stringify(Object.assign({ id: "org.example.clock", api: 1, devices: devices }, row.file));

        text += new Array(Math.max(0, (row.length || 0) - text.length) + 1).join(" ");
        compare(Release.parseDevice(text, "org.example.clock", "ACDE3467"), row.expected);
    }

    // The signature of a key of small order says nothing, because everyone can make one.
    function test_keys_of_small_order_data() {
        var eight = ["26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03"];
        var middle = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
        var zeros = middle.replace(/f/g, "0");

        return [
            "00" + zeros + "00", "00" + zeros + "80",
            "01" + zeros + "00", "01" + zeros + "80",
            eight[0] + "05", eight[0] + "85",
            eight[1] + "7a", eight[1] + "fa",
            "ec" + middle + "7f", "ec" + middle + "ff",
            "ed" + middle + "7f", "ed" + middle + "ff",
            "ee" + middle + "7f", "ee" + middle + "ff"
        ].map(function (key) { return { tag: key }; });
    }

    function test_keys_of_small_order(row) {
        // The first test key of RFC 8032.
        var key = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

        compare(Release.areKeys([key]), true);
        compare(Release.areKeys([row.tag]), false);
        compare(Release.areKeys([key, row.tag]), false);
    }

    function test_report_data() {
        return [
            { tag: "first", record: "", expected: "2026-02-01 1.0.1:opened" },
            { tag: "same day", record: "2026-02-01 1.0.0:failed", expected: "2026-02-01 1.0.0:failed 1.0.1:opened" },
            { tag: "day before", record: "2026-01-31 1.0.1:opened", expected: "2026-02-01 1.0.1:opened" },
            { tag: "sent before midnight", day: "2026-01-31", record: "2026-02-01 1.0.1:opened", expected: "2026-02-01 1.0.1:opened" }
        ];
    }

    function test_report(row) {
        compare(Release.addReport(row.record, row.day || "2026-02-01", "2026-02-01", "1.0.1", "opened"), row.expected);
    }

    function test_newer_data() {
        return [
            { tag: "higher", published: "1.0.1", revision: "", isNewer: true },
            { tag: "higher in the first number", published: "2.0.0", revision: "", isNewer: true },
            { tag: "higher as a number and lower as text", published: "1.0.10", installed: "1.0.9", revision: "", isNewer: true },
            { tag: "lower", published: "0.9.9", revision: "", isNewer: false },
            { tag: "lower with another revision", published: "0.9.9", revision: "fedcba9876543210", isNewer: false },
            { tag: "equal with an unknown revision", published: "1.0.0", revision: "", isNewer: false },
            { tag: "equal with the same revision", published: "1.0.0", revision: "0123456789abcdef", isNewer: false },
            { tag: "equal with another revision", published: "1.0.0", revision: "fedcba9876543210", isNewer: true }
        ];
    }

    function test_newer(row) {
        var release = { version: row.published, revision: "0123456789abcdef" };

        compare(Release.isNewer(release, row.installed || "1.0.0", row.revision), row.isNewer);
    }
}
