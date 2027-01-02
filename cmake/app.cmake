# `quilm build` adds this file to the CMake project of an app, so that the app needs no line for its packages.

function(quilm_find_targets folder)
    get_property(targets DIRECTORY "${folder}" PROPERTY BUILDSYSTEM_TARGETS)
    get_property(subfolders DIRECTORY "${folder}" PROPERTY SUBDIRECTORIES)

    foreach(target IN LISTS targets)
        get_target_property(type ${target} TYPE)
        get_target_property(is_excluded ${target} EXCLUDE_FROM_ALL)

        if(ANDROID AND type STREQUAL "MODULE_LIBRARY")
            set_property(GLOBAL APPEND PROPERTY QUILM_TARGETS ${target})
        elseif(type STREQUAL "EXECUTABLE" AND NOT is_excluded)
            set_property(GLOBAL APPEND PROPERTY QUILM_TARGETS ${target})
        endif()
    endforeach()

    foreach(subfolder IN LISTS subfolders)
        quilm_find_targets("${subfolder}")
    endforeach()
endfunction()

function(quilm_set_android_versions)
    math(EXPR code "${CMAKE_PROJECT_VERSION_MAJOR} * 1000000 + ${CMAKE_PROJECT_VERSION_MINOR} * 1000 + ${CMAKE_PROJECT_VERSION_PATCH}")

    foreach(target IN LISTS ARGN)
        get_target_property(name ${target} QT_ANDROID_VERSION_NAME)
        get_target_property(number ${target} QT_ANDROID_VERSION_CODE)

        if(NOT name)
            set_target_properties(${target} PROPERTIES QT_ANDROID_VERSION_NAME "${CMAKE_PROJECT_VERSION}")
        endif()
        if(NOT number)
            set_target_properties(${target} PROPERTIES QT_ANDROID_VERSION_CODE "${code}")
        endif()
    endforeach()
endfunction()

# Qt leaves out the last number in the version that people see, and then 1.0.1 looks the same as 1.0.0.
function(quilm_set_apple_versions app)
    foreach(property IN ITEMS MACOSX_BUNDLE_SHORT_VERSION_STRING MACOSX_BUNDLE_BUNDLE_VERSION)
        get_target_property(version ${app} ${property})

        if(NOT version AND NOT ${property})
            set_target_properties(${app} PROPERTIES ${property} "${CMAKE_PROJECT_VERSION}")
        endif()
    endforeach()
endfunction()

function(quilm_install_app app)
    include(GNUInstallDirs)
    find_package(Qt6 REQUIRED COMPONENTS Qml)

    if(APPLE)
        set_target_properties(${app} PROPERTIES MACOSX_BUNDLE TRUE)
        set(executable "$<TARGET_FILE_NAME:${app}>.app")
        # quilm gives the certificate only to the installation, and not to the build of the app.
        set(options "DEPLOY_TOOL_OPTIONS \$ENV{QUILM_DEPLOY_OPTIONS}")
    else()
        set(executable "$<TARGET_FILE:${app}>")
        set(options "GENERATE_QT_CONF")
    endif()

    # windeployqt adds an installer for the libraries of Visual C++, and the app does not start before somebody runs it. CMake adds the libraries.
    if(MSVC)
        set(options "${options} NO_COMPILER_RUNTIME")
        set(CMAKE_INSTALL_SYSTEM_RUNTIME_DESTINATION "${CMAKE_INSTALL_BINDIR}")
        include(InstallRequiredSystemLibraries)
    endif()

    install(TARGETS ${app} BUNDLE DESTINATION . RUNTIME DESTINATION "${CMAKE_INSTALL_BINDIR}")
    qt6_generate_deploy_script(TARGET ${app} NAME quilm OUTPUT_SCRIPT script CONTENT "
qt6_deploy_qml_imports(TARGET ${app} PLUGINS_FOUND plugins)
qt6_deploy_runtime_dependencies(EXECUTABLE \"${executable}\" ADDITIONAL_MODULES \${plugins} ${options})
")
    install(SCRIPT "${script}")
    file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/quilm-executable.txt" CONTENT "$<TARGET_FILE_NAME:${app}>" CONDITION "$<CONFIG:Release>")
endfunction()

function(quilm_prepare)
    set(systems_android Android)
    set(systems_windows Windows)
    set(systems_linux Linux)
    set(systems_macos Darwin)
    set(systems_ios iOS)

    if(NOT CMAKE_SYSTEM_NAME STREQUAL systems_${QUILM_PLATFORM})
        message(FATAL_ERROR "QT_ROOT_DIR has the Qt for ${CMAKE_SYSTEM_NAME}. Set it to the folder of the Qt for ${QUILM_PLATFORM}.")
    endif()
    if(NOT CMAKE_PROJECT_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+$")
        message(FATAL_ERROR "The app has no version. Add three numbers to its CMakeLists.txt: project(${CMAKE_PROJECT_NAME} VERSION 1.0.0).")
    endif()

    quilm_find_targets("${CMAKE_SOURCE_DIR}")
    get_property(targets GLOBAL PROPERTY QUILM_TARGETS)

    if(ANDROID)
        quilm_set_android_versions(${targets})
        set(app "${QUILM_TARGET}")
    else()
        if(QUILM_TARGET)
            set(app "${QUILM_TARGET}")
        else()
            set(app "${targets}")
        endif()

        list(LENGTH app count)

        if(NOT count EQUAL 1 OR NOT app IN_LIST targets)
            list(JOIN targets ", " names)
            message(FATAL_ERROR "quilm does not know which target is the app. Set \"target\" in quilm.json to one of these: ${names}.")
        endif()
        if(APPLE)
            quilm_set_apple_versions(${app})
        endif()
        if(IOS)
            set_target_properties(${app} PROPERTIES XCODE_ATTRIBUTE_SKIP_INSTALL NO XCODE_ATTRIBUTE_INSTALL_PATH "$(LOCAL_APPS_DIR)")
        else()
            quilm_install_app(${app})
        endif()
    endif()

    file(WRITE "${CMAKE_BINARY_DIR}/quilm-app.txt" "${CMAKE_PROJECT_NAME}\n${CMAKE_PROJECT_VERSION}\n${app}\n")
endfunction()

# At the end of the CMakeLists.txt, all the targets exist.
cmake_language(DEFER CALL quilm_prepare)
