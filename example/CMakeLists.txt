cmake_minimum_required(VERSION 3.24)
project(clock VERSION 1.0.0 LANGUAGES CXX)

find_package(Qt6 REQUIRED COMPONENTS Quick)
qt_standard_project_setup()

qt_add_executable(clock WIN32 MACOSX_BUNDLE main.cpp)
target_link_libraries(clock PRIVATE Qt6::Quick)
set_target_properties(clock PROPERTIES
    MACOSX_BUNDLE_GUI_IDENTIFIER org.example.clock
    QT_ANDROID_PACKAGE_NAME org.example.clock
)

# An app of your own has the folders `ota` and `app` next to main.qml, and needs only one of these calls.
file(GLOB_RECURSE ota CONFIGURE_DEPENDS ../qml/*)
qt_add_resources(clock launcher PREFIX / FILES main.qml Launcher.qml)
qt_add_resources(clock ota PREFIX /ota BASE ../qml FILES ${ota})
qt_add_resources(clock app PREFIX /app BASE 1.0.0 FILES 1.0.0/Root.qml)

# Qt has no TLS for Android, and the channel of an app has an address with https.
if(ANDROID)
    include(FetchContent)
    FetchContent_Declare(android_openssl
        URL https://github.com/KDAB/android_openssl/archive/b71f1470962019bd89534a2919f5925f93bc5779.zip
        URL_HASH SHA256=9277d62ecdb4809801e2c369e0a639c154e0d9137e8d60863b44bf07d16ed5b3
    )
    FetchContent_MakeAvailable(android_openssl)
    include(${android_openssl_SOURCE_DIR}/android_openssl.cmake)
    add_android_openssl_libraries(clock)
endif()
