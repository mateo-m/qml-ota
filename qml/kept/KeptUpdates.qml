import QtQuick 2.15
import QtQuick.LocalStorage 2.15
import "../signed/files.mjs" as OtaFiles

// Keeps updates on the device, in parts. Two updates share the parts that are the same, so the launcher downloads only what changed.
Item {
    id: kept

    property string applicationId
    property string channel
    property int timeout
    // The revision that opens or runs. An update that still starts does not count as opened yet.
    property string opening
    readonly property bool isBusy: internal.coming !== null
    readonly property real progress: internal.progress

    signal saved()
    // The host has no parts of this update, or the device cannot keep them.
    signal absent()
    signal refused()
    signal linked(string address)
    signal unlinked()

    // The complete updates of the channel, the last saved one first. `key` is the public key that fitted the signature.
    function read() {
        try {
            return internal.run(function (transaction) {
                return internal.getRows(transaction, "SELECT version, revision, key FROM releases WHERE channel = ? ORDER BY rowid DESC", [kept.channel]);
            });
        } catch (error) {
            console.error("quilm: cannot read the updates on the device: " + error);
            return [];
        }
    }

    function forget(revision) {
        try {
            internal.run(function (transaction) {
                transaction.executeSql("DELETE FROM releases WHERE channel = ? AND revision = ?", [kept.channel, revision]);
                internal.removeUnused(transaction);
            });
        } catch (error) {
            console.error("quilm: cannot remove an update from the device: " + error);
        }
    }

    // The last two opened updates stay when a newer one comes, because the one on the screen can still fail.
    function setOpened(revision) {
        try {
            internal.run(function (transaction) {
                transaction.executeSql("UPDATE releases SET opened = ? WHERE channel = ? AND revision = ?", [Date.now(), kept.channel, revision]);
            });
        } catch (error) {
            console.error("quilm: cannot write to the updates on the device: " + error);
        }
    }

    function download(release, keys, entry) {
        internal.job += 1;
        internal.coming = release;
        internal.progress = -1;
        limit.restart();

        try {
            var known = internal.run(function (transaction) {
                return internal.getRows(transaction, "SELECT hash FROM parts", []).map(function (row) { return row.hash; });
            });

            downloader.item.sendMessage({
                job: internal.job,
                channel: release.channel,
                id: kept.applicationId,
                version: release.version,
                revision: release.revision,
                keys: Array.prototype.slice.call(keys),
                entry: entry,
                known: known
            });
        } catch (error) {
            internal.endWithout(error);
        }
    }

    function link(revision, entry) {
        internal.linkJob += 1;
        internal.linked = revision;
        internal.addresses = null;
        internal.entry = entry;

        try {
            var files = internal.run(function (transaction) {
                var row = internal.getRows(transaction, "SELECT files FROM releases WHERE channel = ? AND revision = ?", [kept.channel, revision])[0];

                return JSON.parse(row.files).map(function (file) {
                    return { name: file.name, text: internal.getRows(transaction, "SELECT text FROM parts WHERE hash = ?", [file.hash])[0].text };
                });
            });

            linker.sendMessage({ job: internal.linkJob, files: files, launcher: String(Qt.resolvedUrl("../signed/files.mjs")) });
        } catch (error) {
            console.error("quilm: cannot open the update on the device: " + error);
            kept.unlinked();
        }
    }

    // Before the first object of an update. Until then, the version on the screen still finds its own files.
    function useLinked(revision) {
        // A linked update that could not open leaves its addresses here.
        if (internal.addresses && internal.linked === revision) OtaFiles.setAddresses(internal.addresses);
        internal.addresses = null;
    }

    QtObject {
        id: internal

        property var database: null
        // An answer with another number belongs to a request that is over.
        property int job: 0
        property int linkJob: 0
        property var coming: null
        property string entry
        property string linked
        property var addresses: null
        property real progress: -1

        function run(action) {
            if (!internal.database) {
                internal.database = LocalStorage.openDatabaseSync("quilm " + kept.applicationId, "", "Updates of " + kept.applicationId, 16000000);
                internal.database.transaction(function (transaction) {
                    transaction.executeSql("CREATE TABLE IF NOT EXISTS parts (hash TEXT PRIMARY KEY, text TEXT NOT NULL)");
                    transaction.executeSql("CREATE TABLE IF NOT EXISTS releases (channel TEXT NOT NULL, version TEXT NOT NULL, revision TEXT NOT NULL, key TEXT NOT NULL, files TEXT NOT NULL, opened INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (channel, revision))");
                    // A new package can have another channel, and nothing else removes the updates of the old one.
                    if (transaction.executeSql("DELETE FROM releases WHERE channel <> ?", [kept.channel]).rowsAffected > 0) internal.removeUnused(transaction);
                });
            }

            var result;

            internal.database.transaction(function (transaction) { result = action(transaction); });

            return result;
        }

        function getRows(transaction, query, values) {
            var found = transaction.executeSql(query, values).rows;
            var rows = [];

            for (var index = 0; index < found.length; index++) rows.push(found.item(index));

            return rows;
        }

        function removeUnused(transaction) {
            var used = {};

            internal.getRows(transaction, "SELECT files FROM releases", []).forEach(function (row) {
                JSON.parse(row.files).forEach(function (file) { used[file.hash] = true; });
            });
            internal.getRows(transaction, "SELECT hash FROM parts", []).forEach(function (row) {
                if (!used[row.hash]) transaction.executeSql("DELETE FROM parts WHERE hash = ?", [row.hash]);
            });
        }

        function saveParts(parts) {
            internal.run(function (transaction) {
                parts.forEach(function (part) { transaction.executeSql("REPLACE INTO parts VALUES (?, ?)", [part.hash, part.text]); });
            });
        }

        function saveRelease(key, files) {
            var release = internal.coming;

            internal.run(function (transaction) {
                // Another window of the app can remove a part in the meantime.
                files.forEach(function (file) {
                    if (internal.getRows(transaction, "SELECT hash FROM parts WHERE hash = ?", [file.hash]).length === 0) throw new Error("a part is not on the device any more");
                });
                transaction.executeSql("REPLACE INTO releases (channel, version, revision, key, files) VALUES (?, ?, ?, ?, ?)", [kept.channel, release.version, release.revision, key, JSON.stringify(files)]);
                transaction.executeSql("DELETE FROM releases WHERE channel = ? AND revision NOT IN (?, ?) AND revision NOT IN (SELECT revision FROM releases WHERE channel = ? AND opened > 0 ORDER BY opened DESC LIMIT 2)", [kept.channel, release.revision, kept.opening, kept.channel]);
                internal.removeUnused(transaction);
            });
        }

        function end() {
            internal.job += 1;
            internal.coming = null;
            internal.progress = -1;
            limit.stop();
        }

        // Qt cannot stop a request in a worker, so the open ones end with their worker.
        function stop() {
            internal.end();
            downloader.active = false;
            downloader.active = true;
        }

        function endWithout(error) {
            console.error("quilm: cannot keep the update on the device: " + error);
            internal.stop();
            kept.absent();
        }

        function refuse(problem) {
            console.error("quilm: refused the update: " + problem);
            internal.stop();
            kept.refused();
        }

        function receive(answer) {
            if (answer.job !== internal.job) return;

            if (answer.kind === "refused") internal.refuse(answer.problem);
            else if (answer.kind === "absent") {
                internal.end();
                kept.absent();
            } else if (answer.kind === "progress") limit.restart();
            else {
                try {
                    if (answer.kind === "parts") internal.saveParts(answer.parts);
                    else internal.saveRelease(answer.key, answer.files);
                } catch (error) {
                    internal.endWithout(error);
                    return;
                }

                if (answer.kind === "parts") {
                    limit.restart();
                    internal.progress = answer.progress;
                    return;
                }

                internal.end();
                kept.saved();
            }
        }

        function receiveLinked(answer) {
            if (answer.job !== internal.linkJob) return;

            if (answer.kind !== "linked") {
                console.error("quilm: cannot open the update on the device: " + answer.problem);
                kept.unlinked();
                return;
            }

            var address = answer.addresses[internal.entry];

            // A new package can give another name to the entry.
            if (!address) {
                console.error("quilm: the update on the device has no " + internal.entry);
                kept.unlinked();
                return;
            }

            internal.addresses = answer.addresses;
            kept.linked(address);
        }
    }

    Timer {
        id: limit

        interval: kept.timeout
        onTriggered: internal.refuse("the host stopped to answer")
    }

    Loader {
        id: downloader

        sourceComponent: WorkerScript {
            source: "worker.mjs"
            onMessage: function (messageObject) { internal.receive(messageObject); }
        }
    }

    WorkerScript {
        id: linker

        source: "worker.mjs"
        onMessage: function (messageObject) { internal.receiveLinked(messageObject); }
    }
}
