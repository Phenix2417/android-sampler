cmake_minimum_required(VERSION 3.16)
project(groovebox CXX C)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(PkgConfig REQUIRED)
pkg_check_modules(SDL2 REQUIRED IMPORTED_TARGET sdl2)

# The phone app's sound engine, shared as is.
set(ENGINE ${CMAKE_CURRENT_SOURCE_DIR}/../modules/daw-engine/android/src/main/cpp)
add_library(engine STATIC
  ${ENGINE}/DawEngine.cpp ${ENGINE}/SamplerInstrument.cpp ${ENGINE}/SynthInstrument.cpp ${ENGINE}/SoundFont.cpp)
target_include_directories(engine PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src/shim ${ENGINE})
target_link_libraries(engine PUBLIC PkgConfig::SDL2 pthread)
target_compile_options(engine PRIVATE -O2 -w)

file(GLOB APP_SRC src/*.cpp)
add_executable(groovebox ${APP_SRC})
target_include_directories(groovebox PRIVATE src)
if(GB_BUILD)
  target_compile_definitions(groovebox PRIVATE GB_BUILD=${GB_BUILD})
endif()
target_link_libraries(groovebox PRIVATE engine m)
if(GB_DUO_TEST)  # PC tests: the second screen as an off-screen surface
  target_compile_definitions(groovebox PRIVATE GB_DUO_TEST)
  target_link_libraries(groovebox PRIVATE EGL GLESv2)
endif()
if(STATIC_CXX)
  target_link_options(groovebox PRIVATE -static-libstdc++ -static-libgcc)
endif()
