import QtQuick 2.15
import QtTest 1.15
import "server.js" as Server

// The launcher on the channels that `explain.test.ts` explains.
TestCase {
    id: tests

    property var app: null

    name: "Explained"

    Component {
        id: settings

        QtObject {
            property string otaFailures
            property string otaDevice: Server.code + " shown"
        }
    }

    function cleanup() {
        if (tests.app) tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function test_explained_data() {
        return Server.explained.map(function (row) { return Object.assign({ tag: [row.channel, row.code].concat(row.keys || []).join(" ") }, row); });
    }

    function test_explained(row) {
        var part = Qt.createComponent("../installed/app/plain.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        compare(part.errorString(), "");
        tests.app = part.createObject(null);

        var loader = tests.app.loader;

        loader.settings = createTemporaryObject(settings, tests, { otaFailures: row.failures || "" });
        loader.publicKeys = (row.keys || []).map(function (name) { return Server[name]; });
        if (row.limit) loader.checkTimeout = loader.downloadTimeout = row.limit;
        loader.channel = Server.address + "/" + row.channel + "/";
        loader.start();
        tryCompare(loader, "ready", true, 10000);
        compare(loader.isUpdate, row.isUpdate);
    }
}
