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
        compare(Release.parse(text, "org.example.clock"), row.isRight ? { version: answer.version, revision: answer.revision } : null);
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
