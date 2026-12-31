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
