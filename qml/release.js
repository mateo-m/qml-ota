.pragma library

var MOST_FAILURES = 3;

var MARK = "checking ";

// What current.json names while a channel has a rollout and no stable version. The first launchers need a release there.
var NO_REVISION = "0000000000000000";

// Without characters that look the same on a television, such as 0 and O, 1 and I, 2 and Z, 5 and S, 8 and B.
var CODE_LETTERS = "ACDEFGHJKMNPQRTUVWXY34679";

var CODE_LENGTH = 8;

var SHOWN = " shown";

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

function readFile(text, most, applicationId) {
    if (text.length > most) return null;

    try {
        var file = JSON.parse(text);

        return file && file.id === applicationId && file.api === 1 ? file : null;
    } catch (error) {
        return null;
    }
}

function readRelease(value) {
    return value && isVersion(value.version) && isRevision(value.revision) ? { version: value.version, revision: value.revision } : null;
}

// Puts `first` before the others, and names no release twice. Another channel can have the same files, also under another version.
function addFirst(first, releases) {
    return first.concat(releases.filter(function (release) {
        return !first.some(function (other) { return other.revision === release.revision && other.version === release.version && other.channel === release.channel; });
    }));
}

// The releases for this device in the text of current.json, the best one first. It is null when the text is not valid.
function parse(text, applicationId, code) {
    var file = readFile(text, 1024, applicationId);
    var stable = readRelease(file);

    if (!stable) return null;

    var rollout = readRelease(file.rollout);
    var isChosen = rollout !== null && code !== "" && isShare(file.rollout.share) && getGroup(code, rollout.revision) < file.rollout.share;

    return addFirst(isChosen ? [rollout] : [], stable.revision === NO_REVISION ? [] : [stable]);
}

// The release or the channel of a test device in the text of devices.json.
function parseDevice(text, applicationId, code) {
    var file = readFile(text, 65536, applicationId);
    var device = file && file.devices ? file.devices[code] : null;

    if (device && typeof device.channel === "string" && isChannel(device.channel)) return { channel: device.channel };

    return readRelease(device);
}

// Most channels have no devices.json, and some hosts answer with 403 or with a page then.
function isMissing(status) {
    return status === 0 || status === 429 || status >= 500;
}

function isShare(value) {
    return typeof value === "number" && value >= 1 && value <= 99 && value % 1 === 0;
}

// A number from 0 to 99. It differs for each revision, so no device is always among the first. This is FNV-1a with the last step of MurmurHash3, because the lowest bits of FNV-1a alone stay related between two revisions.
function getGroup(code, revision) {
    var text = code + revision;
    var hash = 0x811c9dc5;

    for (var index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);

    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);

    return ((hash ^ (hash >>> 16)) >>> 0) % 100;
}

function createCode() {
    var code = "";

    while (code.length < CODE_LENGTH) code += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)];

    return code;
}

// The settings keep a text such as "ACDE3467", or "ACDE3467 shown" once the app showed the code to a person.
function readCode(device) {
    return typeof device === "string" && new RegExp("^[" + CODE_LETTERS + "]{" + CODE_LENGTH + "}(" + SHOWN + ")?$").test(device) ? device.slice(0, CODE_LENGTH) : "";
}

// Only a person who saw the code can assign it, so the other devices do not ask for devices.json.
function isTestDevice(device) {
    return readCode(device) !== "" && device.length > CODE_LENGTH;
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

function getNewer(releases, version, revision) {
    return releases.filter(function (release) { return isNewer(release, version, revision); });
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
