#include "native_broker_context.hpp"
#include "native_service_install.hpp"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <string>
#include <vector>

namespace kmj::supervisor {
namespace {
struct Handle {
  HANDLE h=nullptr;
  ~Handle(){if(h)CloseHandle(h);}
};
bool fixed_image_matches() {
  const std::wstring expected=fixed_native_service_image_path();
  if(expected.empty() || expected.size()>1024)return false;
  std::vector<wchar_t> buffer(32768);
  DWORD size=static_cast<DWORD>(buffer.size());
  if(!QueryFullProcessImageNameW(GetCurrentProcess(),0,buffer.data(),&size) ||
     size==0 || size>=buffer.size())return false;
  return CompareStringOrdinal(expected.data(),static_cast<int>(expected.size()),
      buffer.data(),static_cast<int>(size),TRUE)==CSTR_EQUAL;
}
bool check_context() {
  HANDLE thread=nullptr;
  if(OpenThreadToken(GetCurrentThread(),TOKEN_QUERY,TRUE,&thread)) {
    CloseHandle(thread);
    return false;
  }
  if(GetLastError()!=ERROR_NO_TOKEN)return false;
  Handle token;
  if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token.h))return false;
  DWORD size=0,session=0,process_session=0;
  if(!GetTokenInformation(token.h,TokenSessionId,&session,sizeof(session),&size) ||
     size!=sizeof(session) || session!=0 ||
     !ProcessIdToSessionId(GetCurrentProcessId(),&process_session) ||
     process_session!=0)return false;
  size=0;
  if(GetTokenInformation(token.h,TokenUser,nullptr,0,&size) ||
     GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
     size<sizeof(TOKEN_USER) || size>65536)return false;
  std::vector<BYTE> data(size);
  if(!GetTokenInformation(token.h,TokenUser,data.data(),size,&size) ||
     size<sizeof(TOKEN_USER))return false;
  BYTE sid[SECURITY_MAX_SID_SIZE]{};
  DWORD sid_size=sizeof(sid);
  if(!CreateWellKnownSid(WinLocalSystemSid,nullptr,sid,&sid_size))
    return false;
  const auto* user=reinterpret_cast<const TOKEN_USER*>(data.data());
  return valid_native_broker_context({
      EqualSid(user->User.Sid,sid)!=FALSE,
      session==0 && process_session==0,
      true,
      fixed_image_matches()});
}
}
bool observe_native_broker_context() noexcept {
  try {return check_context();} catch (...) {return false;}
}
} // namespace kmj::supervisor
