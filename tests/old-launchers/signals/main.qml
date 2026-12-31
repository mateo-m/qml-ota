import QtQuick 2.15
import fbx.application 1.0
import "build.js" as Build
import "qml" as Look

// WARNING: The Application of the Player is a window, and a window takes no Keys. The keys go to the FocusScope inside it.
Application {
    id: launcher

    property bool isInFiles: /^(file|qrc):/.test(Qt.resolvedUrl("."))
    property bool isSavedReady: false
    property string newest
    property bool isAnswered: Build.updatesUrl === ""
    property var part: null
    property var app: null
    property string phase: "checking"
    readonly property bool isStarting: splash.active
    readonly property bool isReady: phase === "ready" || (phase === "installed" && app !== null && app.hasPage)

    function askNewest() {
        var request = new XMLHttpRequest();

        request.onreadystatechange = function () {
            if (request.readyState !== XMLHttpRequest.DONE) return;
            if (request.status === 200 && /^[0-9a-f]{16}$/.test(request.responseText)) launcher.newest = request.responseText;
            launcher.isAnswered = true;
            launcher.pickVersion();
        };
        request.open("GET", Build.updatesUrl + "newest.txt");
        request.send();
    }

    function waitAtMost(milliseconds) {
        limit.interval = milliseconds;
        limit.restart();
    }

    function pickVersion() {
        if (launcher.part || !launcher.isAnswered) return;
        var tried = saved.tries.split(" ");
        var tries = tried[0] === launcher.newest ? Number(tried[1]) : 0;

        if (launcher.newest === "" || launcher.newest === Build.version) launcher.openInstalled();
        else if (!launcher.isSavedReady) launcher.waitAtMost(3000);
        else if (tries >= 3) launcher.openInstalled();
        else {
            // WARNING: A version that stops the app cannot say so, and QML gives one error for a bad file and for a network that went off. Three starts tell them apart.
            saved.tries = launcher.newest + " " + (tries + 1);
            launcher.phase = "downloading";
            launcher.waitAtMost(10000);
            launcher.load(Build.updatesUrl + launcher.newest + "/App.qml", launcher.openNewest);
        }
    }

    function load(url, open) {
        var part = Qt.createComponent(url, Component.Asynchronous, launcher);

        function check() {
            if (part.status === Component.Loading) return;
            part.statusChanged.disconnect(check);
            if (launcher.part === part) open(part);
        }

        launcher.part = part;

        if (part.status === Component.Loading) part.statusChanged.connect(check);
        else check();
    }

    function openInstalled() {
        limit.stop();
        if (launcher.app) launcher.app.destroy();
        launcher.app = null;
        launcher.phase = "installed";
        launcher.load(Qt.resolvedUrl("App.qml"), function (part) {
            launcher.show(part, { isFallback: Build.updatesUrl !== "" && launcher.newest !== Build.version });
        });
    }

    function openNewest(part) {
        if (part.status !== Component.Ready) {
            console.error(part.errorString());
            launcher.openInstalled();
            return;
        }

        launcher.phase = "installing";
        launcher.waitAtMost(20000);
        launcher.show(part, { coreWorker: launcher.isInFiles ? Qt.resolvedUrl("LoadedCoreWorker.qml") : "" });
        if (!launcher.app) {
            launcher.openInstalled();
            return;
        }

        launcher.app.started.connect(launcher.trustVersion);
        launcher.app.failed.connect(launcher.openInstalled);
    }

    function trustVersion() {
        limit.stop();
        saved.tries = "";
        launcher.phase = "ready";
    }

    function show(part, properties) {
        launcher.app = part.createObject(room, Object.assign({ saved: saved }, properties));
        if (launcher.app) launcher.app.isSavedReady = launcher.isSavedReady;
    }

    function takeSaved() {
        launcher.isSavedReady = true;
        if (launcher.app) launcher.app.isSavedReady = true;
        else launcher.pickVersion();
    }

    Component.onCompleted: {
        if (launcher.isAnswered) launcher.openInstalled();
        else {
            launcher.askNewest();
            launcher.waitAtMost(1500);
        }
    }

    // WARNING: Each change writes all the values of this object to one file. A second Settings object removes the values of this one.
    Settings {
        id: saved

        property string backendUrl
        property string token
        property string home
        property string unsentWrites
        property string knownCards
        property string playedSources
        property string orderingChoices
        property string recentSearches
        property string keptAnswers
        property string lastPosition
        property string tries

        // WARNING: The Player sends `ready` after `Component.onCompleted` or before it, and again when a value changes outside the app.
        onReady: Qt.callLater(launcher.takeSaved)
    }

    // WARNING: A server that does not answer sends no event, and a version that does not start sends none. On the Player, the core of a good version starts after 9 seconds.
    Timer {
        id: limit

        onTriggered: launcher.openInstalled()
    }

    Rectangle {
        anchors.fill: parent
        color: Look.Palette.canvas
    }

    Item {
        id: room

        anchors.fill: parent
        enabled: launcher.isReady || !splash.active
    }

    Loader {
        id: splash

        anchors.fill: parent
        sourceComponent: BootSplash {
            page: room
            phase: launcher.phase
            progress: launcher.phase === "downloading" && launcher.part ? launcher.part.progress : -1
            isReady: launcher.isReady
            onFinished: splash.active = false
        }
    }
}
