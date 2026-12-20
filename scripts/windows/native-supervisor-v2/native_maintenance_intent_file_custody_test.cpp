#include "native_maintenance_intent_file_custody.hpp"
#include <array>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;
namespace {
void require(bool condition) {
  if(!condition)throw std::runtime_error("NATIVE_MAINTENANCE_FILE_CUSTODY_NEGATIVE");
}
}
int main() {
  try {
    BY_HANDLE_FILE_INFORMATION info{};
    info.nNumberOfLinks=1;
    info.nFileSizeLow=512;
    info.dwFileAttributes=FILE_ATTRIBUTE_ARCHIVE;
    require(valid_native_maintenance_file_metadata(info));
    auto invalid=info;invalid.nNumberOfLinks=0;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.nNumberOfLinks=2;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.nFileSizeLow=0;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.nFileSizeLow=1024*1024+1;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.nFileSizeHigh=1;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.dwFileAttributes=FILE_ATTRIBUTE_REPARSE_POINT;
    require(!valid_native_maintenance_file_metadata(invalid));
    invalid=info;invalid.dwFileAttributes=FILE_ATTRIBUTE_DIRECTORY;
    require(!valid_native_maintenance_file_metadata(invalid));

    // This test never creates a protected root or opens an SCM handle.
    // An existing protected maintenance ledger, if any, may be observed
    // but cannot be consumed/modified by this public read-only API.
    NativeMaintenanceFileObservation out{};
    out.bytes=100;out.rows=2;out.last_sequence=42;out.pending=true;
    const auto state=observe_native_maintenance_intent_file_custody(out);
    if(state!=NativeMaintenanceFileCustody::canonical_protected_bytes_only) {
      require(out.bytes==0 && out.rows==0 && out.last_sequence==0 &&
              !out.pending && out.sha256==std::array<std::uint8_t,32>{});
    } else {
      require(out.bytes>0 && out.bytes<=1024*1024 && out.rows>0 &&
              out.rows<=1024);
    }
    std::cout<<"NATIVE_MAINTENANCE_FILE_READ_ONLY_NEGATIVES=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_MAINTENANCE_FILE_READ_ONLY_NEGATIVES=FAIL\n";
    return 1;
  }
}
