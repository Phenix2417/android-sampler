cmake_minimum_required(VERSION 3.18)
project(groovebox C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Repository root (android-native/app/src/main/cpp -> five levels up).
get_filename_component(ROOT ${CMAKE_CURRENT_SOURCE_DIR}/../../../../.. ABSOLUTE)

# SDL2 from source (downloaded by the build into android-native/SDL).
set(SDL_SHARED ON CACHE BOOL "" FORCE)
set(SDL_STATIC OFF CACHE BOOL "" FORCE)
set(SDL_TEST OFF CACHE BOOL "" FORCE)
add_subdirectory(${ROOT}/android-native/SDL SDL)

find_package(oboe REQUIRED CONFIG)

# The sound engine, shared with the other versions, on real Oboe.
set(ENGINE ${ROOT}/modules/daw-engine/android/src/main/cpp)
add_library(engine STATIC
  ${ENGINE}/DawEngine.cpp ${ENGINE}/SamplerInstrument.cpp ${ENGINE}/SynthInstrument.cpp ${ENGINE}/SoundFont.cpp)
target_include_directories(engine PUBLIC ${ENGINE})
target_link_libraries(engine PUBLIC oboe::oboe log)
target_compile_options(engine PRIVATE -O2 -w)

# The app (the same sources as the handheld version), as libmain.so for SDL's activity.
file(GLOB APP_SRC ${ROOT}/portmaster/src/*.cpp)
add_library(main SHARED ${APP_SRC})
target_include_directories(main PRIVATE ${ROOT}/portmaster/src)
target_compile_definitions(main PRIVATE GB_BUILD=${GB_BUILD})
target_compile_options(main PRIVATE -O2)
target_link_libraries(main PRIVATE engine SDL2::SDL2 android log EGL m)
