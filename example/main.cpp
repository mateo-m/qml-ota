#include <QGuiApplication>
#include <QQmlApplicationEngine>

int main(int argc, char *argv[])
{
    QGuiApplication app(argc, argv);

    // Settings of QML does not save without these names.
    app.setOrganizationName("Example");
    app.setOrganizationDomain("example.org");

    QQmlApplicationEngine engine(QUrl("qrc:/main.qml"));

    return engine.rootObjects().isEmpty() ? 1 : app.exec();
}
