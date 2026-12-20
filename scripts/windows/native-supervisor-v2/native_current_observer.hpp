#pragma once
#ifdef _WIN32
#include "supervisor_core.hpp"
namespace kmj::supervisor {
// Only canonical signed READY with active native pair and byte-matched fixed
// installed images can report CURRENT. This neither proves CodeBridge agent
// health nor activates, downloads or installs anything.
Outcome inspect_native_signed_current() noexcept;
} // namespace kmj::supervisor
#endif // _WIN32
