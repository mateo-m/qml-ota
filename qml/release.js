.pragma library

var MOST_FAILURES = 3;

function isChannel(address) {
    return /^(https:\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])|http:\/\/(127\.0\.0\.1|localhost|\[::1\]))(:\d{1,5})?\/([a-z0-9_~-][a-z0-9_.~-]*\/)+$/i.test(address);
}

function isVersion(value) {
    return typeof value === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value);
}

function isRevision(value) {
    return typeof value === "string" && /^[a-f0-9]{16,64}$/.test(value);
}

function parse(text, applicationId) {
    if (text.length > 1024) return null;

    var release;

    try {
        release = JSON.parse(text);
    } catch (error) {
        return null;
    }

    if (!release || release.id !== applicationId || release.api !== 1) return null;
    if (!isVersion(release.version) || !isRevision(release.revision)) return null;

    return { version: release.version, revision: release.revision };
}

function isNewer(release, version, revision) {
    var published = release.version.split(".").map(Number);
    var installed = version.split(".").map(Number);

    for (var index = 0; index < 3; index++) {
        if (published[index] !== installed[index]) return published[index] > installed[index];
    }

    return revision !== "" && release.revision !== revision;
}

function countFailures(record, revision) {
    var parts = /^([a-f0-9]+) (\d+)$/.exec(record);

    return parts && parts[1] === revision ? Number(parts[2]) : 0;
}
