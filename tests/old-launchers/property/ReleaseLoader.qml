import QtQuick 2.15

// The application pins the publisher. The response can select only a revision under that path.
FocusScope {
    id: boot
    property string channel
    property string applicationId
    property string bundledVersion
    property url installed: Qt.resolvedUrl("Root.qml")
    property var settings
    property var pending: null
    property string phase: "waiting"
    property string revision: ""
    property string version: bundledVersion
    property bool remote: false
    readonly property real progress: remote && slot.status===Loader.Loading && slot.progress>0 && slot.progress<1 ? slot.progress : -1
    readonly property var runtime: slot.item
    readonly property bool ready: phase==="ready"

    function validChannel(url) {
        return /^https:\/\/[a-z0-9.-]+\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)+$/.test(url)
    }

    function start() {
        if (phase!=="waiting") return
        if (!validChannel(channel)) return fallback()
        phase="checking"
        var req=new XMLHttpRequest()
        pending=req
        req.onreadystatechange=function() {
            if (pending!==req || req.readyState!==XMLHttpRequest.DONE) return
            pending=null
            if (req.status!==200 || req.responseText.length>1024) return fallback()
            try { choose(JSON.parse(req.responseText)) }
            catch(e) { fallback() }
        }
        req.open("GET",channel+"current.json?check="+Date.now())
        // Neither a lost network nor a component stuck resolving imports signals completion.
        timeout.restart()
        req.send()
    }

    function choose(info) {
        if (phase!=="checking" || !info || info.id!==applicationId || info.api!==1 ||
            typeof info.version!=="string" || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(info.version) ||
            typeof info.revision!=="string" || !/^[a-f0-9]{24}$/.test(info.revision)) return fallback()
        var local=bundledVersion.split("."), next=info.version.split(".")
        for(var i=0;i<3;i++) {
            if (+next[i]>+local[i]) break
            if (+next[i]<+local[i] || i===2) return fallback()
        }
        var prior=settings.otaFailures.split(" ")
        var count=prior[0]===info.revision ? Number(prior[1]) : 0
        if (count>=3) return fallback()
        revision=info.revision
        version=info.version
        settings.otaFailures=revision+" "+(count+1)
        remote=true
        phase="updating"
        timeout.restart()
        slot.setSource(channel+revision+"/Root.qml",{saved:settings,version:version})
    }

    function fallback() {
        if (phase==="bundled" || ready) return
        timeout.stop()
        var req=pending
        pending=null
        if (req) req.abort()
        remote=false
        phase="bundled"
        version=bundledVersion
        slot.setSource(installed,{saved:settings,version:version})
    }

    function accept() {
        if (!runtime || !runtime.loaded || ready) return
        timeout.stop()
        if (remote) settings.otaFailures=""
        phase="ready"
        slot.forceActiveFocus()
    }

    Timer {
        id:timeout
        // Loader reports progress for Root.qml only, so nothing signals that the other files still arrive.
        interval:boot.phase==="checking"?3200:30000
        onTriggered:boot.fallback()
    }
    Loader {
        id:slot
        anchors.fill:parent
        asynchronous:true
        focus:true
        visible:boot.ready
        onLoaded:boot.accept()
        onStatusChanged:if (status===Loader.Error) {
            if (boot.remote) Qt.callLater(boot.fallback)
            else boot.phase="error"
        }
    }
    Connections {
        target:slot.item
        ignoreUnknownSignals:true
        function onLoadedChanged() { boot.accept() }
    }
}
