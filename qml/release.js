.pragma library

var MOST_FAILURES = 3;

var MARK = "checking ";

// Everyone can sign for these keys. The list is that of ge25519_has_small_order() in libsodium 1.0.20, which also ignores the highest bit.
var WEAK_KEYS = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"
];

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

// Only an empty list turns the check off. A wrong value must not open an update that nobody checked.
function isUnsigned(keys) {
    return !!keys && typeof keys === "object" && keys.length === 0;
}

function isWeak(key) {
    var highest = parseInt(key.slice(62), 16) % 128;

    return WEAK_KEYS.indexOf(key.slice(0, 62) + (highest < 16 ? "0" : "") + highest.toString(16)) !== -1;
}

function areKeys(keys) {
    if (!keys || typeof keys !== "object" || !(keys.length > 0)) return false;

    for (var index = 0; index < keys.length; index++) {
        if (typeof keys[index] !== "string" || !/^[a-f0-9]{64}$/.test(keys[index]) || isWeak(keys[index])) return false;
    }

    return true;
}

// Above 0 when the first version is the newer one.
function compareVersions(first, second) {
    var one = first.split(".").map(Number);
    var other = second.split(".").map(Number);

    return one[0] - other[0] || one[1] - other[1] || one[2] - other[2];
}

function isNewer(release, version, revision) {
    var difference = compareVersions(release.version, version);

    return difference > 0 || (difference === 0 && revision !== "" && release.revision !== revision);
}

function removeMark(record) {
    return record.indexOf(MARK) === 0 ? record.slice(MARK.length) : record;
}

// The record is a text such as "0123456789abcdef 1 fedcba9876543210 3", with the failures of each revision.
function readRecord(record) {
    return /^[a-f0-9]+ \d+( [a-f0-9]+ \d+)*$/.test(record) ? record.split(" ") : [];
}

function getRevisions(record) {
    return readRecord(record).filter(function (part, index) { return index % 2 === 0; });
}

function countFailures(record, revision) {
    var index = getRevisions(record).indexOf(revision);

    return index === -1 ? 0 : Number(readRecord(record)[index * 2 + 1]);
}

// A record with this number of failures, without the revisions that are not `known` any more.
function setFailures(record, revision, failures, known) {
    return known.filter(function (other, index) { return other !== revision && known.indexOf(other) === index && countFailures(record, other) > 0; })
        .map(function (other) { return other + " " + countFailures(record, other); })
        .concat(failures > 0 ? [revision + " " + failures] : [])
        .join(" ");
}

// An answer without an end would fill the memory. Qt reads on after abort(), but it keeps nothing. In Qt 5.15, abort() in the event of the headers stops the app, so call this after the event. Before the headers, abort() while the HTTP/2 connection opens blocks every later request to that host.
function stopAnswer(xhr) {
    if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED || xhr.readyState === XMLHttpRequest.LOADING) xhr.abort();
}

// The day in UTC, such as "2026-01-31".
function getDay() {
    return new Date().toISOString().slice(0, 10);
}

// The record of a day is a text such as "2026-01-31 1.0.1:opened 1.0.2:failed". It stays on the device.
function hasReport(record, day, version, outcome) {
    var parts = record.split(" ");

    return parts[0] === day && parts.indexOf(version + ":" + outcome) > 0;
}

// An answer can come after midnight. The record then already belongs to the next day.
function addReport(record, day, today, version, outcome) {
    if (day !== today) return record;

    return (record.split(" ")[0] === day ? record : day) + " " + version + ":" + outcome;
}
