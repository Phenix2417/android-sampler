cmake_minimum_required(VERSION 3.22.1)
project(dawengine LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(oboe REQUIRED CONFIG)

add_library(dawengine SHARED
    DawEngine.cpp
    SamplerInstrument.cpp
    SynthInstrument.cpp
    SoundFont.cpp
    jni_bridge.cpp
)

# Optimise the DSP even in debug builds so dev builds sound like release builds.
target_compile_options(dawengine PRIVATE -O3 -ffast-math -Wall -Wextra)

target_link_libraries(dawengine oboe::oboe log)
