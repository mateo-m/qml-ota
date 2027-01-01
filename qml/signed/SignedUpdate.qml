import QtQuick 2.15
import "files.mjs" as OtaFiles

// It gets and checks a signed update outside the main thread, so the screen does not stop.
WorkerScript {
    id: update

    property string entry

    // The address is empty when the update is not the one that a key signed.
    signal checked(string address)

    function start(request) {
        update.entry = request.entry;
        update.sendMessage(Object.assign({ launcher: String(Qt.resolvedUrl("files.mjs")) }, request));
    }

    source: "worker.mjs"
    onMessage: function (messageObject) {
        if (messageObject.problem) {
            console.error("qml-ota: refused the signed update: " + messageObject.problem);
            update.checked("");
            return;
        }

        OtaFiles.setAddresses(messageObject.addresses);
        update.checked(messageObject.addresses[update.entry]);
    }
}
