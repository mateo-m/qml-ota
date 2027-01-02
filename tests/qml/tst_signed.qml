import QtQuick 2.15
import QtTest 1.15
import "server.js" as Server

TestCase {
    id: tests

    property var app: null
    property var phases: []

    readonly property string first: Server.revision + " 1"

    property url own: "server.js"

    // Qt 5.15 completes an address when a property gets it, and Qt 6 when a type opens it. So it can start from another folder.
    readonly property bool isQt5: String(own) !== "server.js"

    name: "SignedUpdate"

    function open(channel, options) {
        var given = options || {};
        var part = Qt.createComponent((given.app || "../installed/app") + "/plain.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        tests.app = part.createObject(null);
        tests.app.saved.otaFailures = given.failures || "";
        tests.phases = [];
        tests.app.loader.phaseChanged.connect(function () { tests.phases.push(tests.app.loader.phase); });
        tests.app.loader.updateProperties = { origin: "update" };
        tests.app.loader.installedProperties = { origin: "installed" };
        tests.app.loader.channel = Server.address + "/" + channel + "/";
        tests.app.loader.publicKeys = "keys" in given ? given.keys : [Server.key];
        for (var name in given.loader) tests.app.loader[name] = given.loader[name];
        tests.app.loader.start();

        return tests.app.loader;
    }

    function expectUpdate(loader) {
        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, true);
        compare(loader.item.version, "1.0.1");
        compare(loader.item.origin, "update");
        compare(loader.item.saved, tests.app.saved);
        compare(tests.app.saved.otaFailures, "");
        compare(tests.phases, ["checking", "downloading", "starting", "ready"]);
    }

    function expectInstalled(loader, failures) {
        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
        compare(loader.item.version, "1.0.0");
        compare(loader.item.origin, "installed");
        compare(tests.app.saved.otaFailures, failures);
    }

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function test_opens_data() {
        return [
            { tag: "signed" },
            { tag: "signed-late" },
            { tag: "moved/signed" },
            { tag: "signed-by-both-keys" },
            { tag: "signed-for-all" },
            { tag: "launcher without a key", channel: "signed-for-all", keys: [] },
            { tag: "signed-evil-folder" },
            { tag: "signed-good-then-bad" },
            { tag: "another key", channel: "signed-by-another-key", keys: [Server.key, Server.otherKey] }
        ];
    }

    function test_opens(row) {
        var loader = open(row.channel || row.tag, "keys" in row ? { keys: row.keys } : {});

        expectUpdate(loader);
        compare(loader.item.title, "Clock 1.0.1");
    }

    function test_refuses_data() {
        return [
            "newer", "signed-gone", "signed-page", "signed-null", "signed-bad-then-good", "signed-by-another-key", "no-signatures",
            "wrong-signature", "short-signature", "signature-of-another-key", "changed-file", "changed-entry", "missing-file",
            "extra-file", "extra-entry", "other-order", "other-name", "joined-names", "text-in-list", "other-app", "other-version",
            "other-entry", "signed-compressed", "signed-many-files"
        ].map(function (channel) { return { tag: channel }; });
    }

    function test_refuses(row) {
        expectInstalled(open(row.tag), tests.first);
        compare(tests.phases, ["checking", "downloading", "installed", "ready"]);
    }

    function test_refuses_a_wrong_list_of_keys_data() {
        return [
            { tag: "undefined", keys: undefined },
            { tag: "null", keys: null },
            { tag: "text", keys: Server.key },
            { tag: "empty text", keys: "" },
            { tag: "object", keys: {} },
            { tag: "short key", keys: [Server.key.slice(1)] },
            { tag: "one wrong key", keys: [Server.key, "a"] },
            { tag: "key in a list", keys: [[Server.key]] },
            { tag: "zeros", keys: [Server.key.replace(/./g, "0")] }
        ];
    }

    function test_refuses_a_wrong_list_of_keys(row) {
        expectInstalled(open("newer", { keys: row.keys }), "");
        compare(tests.phases, ["installed", "ready"]);
    }

    function readFile() {
        var file = Qt.createQmlObject("import Qt.labs.settings 1.0; Settings { property string otaFailures; fileName: 'plain.ini' }", tests);
        var failures = file.otaFailures;

        file.destroy();

        return failures;
    }

    function close() {
        var failures = tests.app.saved.otaFailures;

        cleanup();

        return { failures: failures };
    }

    // The host can still send an answer that stops the app, so the next start does without a check.
    function test_host_that_does_not_answer_the_check() {
        expectInstalled(open("silent", { loader: { checkTimeout: 200 } }), "checking ");
        expectInstalled(open("signed", tests.close()), "");
        expectUpdate(open("signed", tests.close()));
    }

    function test_late_answer_to_the_check() {
        expectInstalled(open("late", { loader: { checkTimeout: 100 } }), "checking ");
        tryCompare(tests.app.saved, "otaFailures", "");
    }

    function test_app_that_ends_during_the_check_data() { return [{ tag: "no failures", failures: "" }, { tag: "failures", failures: Server.revision + " 2" }]; }

    function test_app_that_ends_during_the_check(row) {
        open("silent", { failures: row.failures });
        // Settings writes its file after 500 ms, and a hostile answer can stop the app before that.
        compare(readFile(), "checking " + row.failures);
        expectInstalled(open("signed", tests.close()), row.failures);
        compare(readFile(), row.failures);
        compare(tests.phases, ["checking", "installed", "ready"]);
        expectUpdate(open("signed", tests.close()));
    }

    // After the time limit, the mark stays for as long as Qt reads the answer. Here Qt must stop, because the host does not.
    function test_check_without_an_end_data() { return [{ tag: "endless" }, { tag: "late-endless" }]; }

    function test_check_without_an_end(row) {
        var loader = open(row.tag, { loader: { checkTimeout: 300 } });

        tryCompare(loader, "ready", true);
        compare(loader.isUpdate, false);
        tryCompare(tests.app.saved, "otaFailures", "");
    }

    function test_host_that_stops() {
        var loader = open("signed-silent", { loader: { downloadTimeout: 300, settingsTimeout: 60000 } });

        expectInstalled(loader, tests.first);
        cleanup();
        // The next app has a new worker, also when the old one still waits.
        expectUpdate(open("signed"));
    }

    function test_app_that_ends_during_the_download() {
        var before = "fedcba9876543210 1";

        open("signed-silent", { failures: before });
        tryCompare(tests.app.loader, "phase", "downloading");

        // A hostile host can name a new revision at each start, so a count for each revision does not stop it.
        var failures = tests.app.saved.otaFailures;

        compare(failures, "checking " + before);
        cleanup();
        expectInstalled(open("signed", { failures: failures }), before);
        compare(tests.phases, ["checking", "installed", "ready"]);
        failures = tests.app.saved.otaFailures;
        cleanup();
        expectUpdate(open("signed", { failures: failures }));
    }

    // Qt opens the file of a WorkerScript only from the device, so this launcher cannot check anything.
    function test_launcher_from_a_server() {
        expectInstalled(open("signed-for-all", { app: Server.address + "/hosted", loader: { downloadTimeout: 300 } }), tests.first);
    }

    function test_answer_after_the_time_limit() {
        var loader = open("signed-late", { loader: { downloadTimeout: 100 } });

        expectInstalled(loader, tests.first);
        wait(600);
        expectInstalled(loader, tests.first);
        compare(tests.phases, ["checking", "downloading", "installed", "ready"]);
    }

    function test_signed_update_that_does_not_start_data() { return [{ tag: "signed-broken" }, { tag: "signed-fails" }]; }

    function test_signed_update_that_does_not_start(row) { expectInstalled(open(row.tag), tests.first); }

    function test_refused_three_times() {
        expectInstalled(open("changed-file", { failures: Server.revision + " 3" }), Server.revision + " 3");
        compare(tests.phases, ["checking", "installed", "ready"]);
    }

    function test_older_signed_update() { expectInstalled(open("signed-older"), ""); }

    // An update without a signature shows what Qt itself does. A signed one does what Qt 5.15 does, in every version.
    function test_files_of_the_update_data() { return [{ tag: "signed-app" }, { tag: "unsigned-app", keys: [] }]; }

    function test_files_of_the_update(row) {
        var loader = open(row.tag, "keys" in row ? { keys: row.keys } : {});

        expectUpdate(loader);

        var item = loader.item;

        compare(item.title, "Signed 1.0.1");
        compare(item.text, "Text of Qt Quick");
        compare(String(item.color), "#102030");
        verify(/^Hello, signed ü 100%\? \/ \d+ \/ 1\.0\.1 \/ 09:05$/.test(item.words), item.words);
        verify(item.shared > 0);
        tryCompare(item, "city", "Zürich");
        tryCompare(item.icon, "status", Image.Ready);
        tryCompare(item.badge, "status", row.keys && !tests.isQt5 ? Image.Error : Image.Ready);
        tryCompare(item.named, "status", Image.Ready);
        tryCompare(item.list.itemAt(0), "status", Image.Ready);
        // The two badges and the root count in one copy of the library.
        verify(item.badge.counted !== item.named.counted);
    }

    function test_code_that_an_update_can_have_data() { return [{ tag: "signed-cases" }, { tag: "unsigned-cases", keys: [] }]; }

    function test_code_that_an_update_can_have(row) {
        var loader = open(row.tag, "keys" in row ? { keys: row.keys } : {});

        expectUpdate(loader);

        var app = loader.item;
        var widths = {
            block: 2, blockOfProperty: 2, binding: 2, defaultProperty: 1, index: 1, query: 2, argument: 1, nextLine: 2, takenFunction: 1,
            textOfAPart: row.keys && !tests.isQt5 ? 1 : 3
        };

        for (var name in widths) tryVerify(function () { return app.getWidths()[name] === widths[name]; }, 2000, name);
        compare(app.getResults(), {
            version: "1.0", text: "star", steps: "argument next line", localName: "local library", afterBracket: 12, afterBrace: 10
        });
        app.open("pages/Newest.qml");
        tryVerify(function () { return app.page.item !== null; });
        compare(app.page.item.name, "2.0");
    }

    function test_files_that_load_later_data() { return test_files_of_the_update_data(); }

    function test_files_that_load_later(row) {
        var loader = open(row.tag, "keys" in row ? { keys: row.keys } : {});

        expectUpdate(loader);

        var opened = loader.item.shared;

        loader.item.openPage("Late");
        loader.item.openLate();
        loader.item.make();
        tryVerify(function () { return loader.item.page.item && loader.item.late.item && loader.item.made; });
        compare(loader.item.page.item.text, "<page>");
        compare(loader.item.late.item.text, "<late>");
        compare(loader.item.made.text, "<made>");
        compare(loader.item.shared, opened + 3);
        loader.item.openWholePage("Late");
        compare(loader.item.isOpen("Late"), true);
        compare(loader.item.isOpen("None"), false);
        loader.item.openPage("None");
        tryCompare(loader.item.page, "status", Loader.Error);
    }

    function measureLongestStop() {
        var last = Date.now();
        var longest = 0;
        var loader = open("signed");

        while (loader.phase === "checking" || loader.phase === "downloading") {
            wait(1);
            longest = Math.max(longest, Date.now() - last);
            last = Date.now();
        }

        expectUpdate(loader);
        cleanup();

        return longest;
    }

    function test_screen_goes_on() {
        // A busy computer can also stop the screen, so the best of three tries counts.
        var stops = [1, 2, 3].map(measureLongestStop);

        verify(Math.min.apply(null, stops) < 200, stops + " ms");
    }
}
