pragma Singleton
import QtQuick 2.15

// The file of the saved values. A test sets it before it opens an app.
QtObject {
    property var values: ({})
    // -1 means that the values never come.
    property int readyAfterMs: 10
}
