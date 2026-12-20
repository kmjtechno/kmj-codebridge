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
  if(!IsValidSid(user->User.Sid))return false;

  // This SCM broker must be the *exact* service, not simply a LocalSystem
  // process executing the expected image. Its NT SERVICE SID is an enabled
  // TokenGroups entry, not TokenUser. An absent/disabled/deny-only group
  // fails closed before the native journal or update lock is accessed.
  constexpr wchar_t service_account[]=
      L"NT SERVICE\\KMJ-CodeBridge-SupervisorV2";
  DWORD sid_bytes=0,domain_bytes=0;
  SID_NAME_USE sid_type{};
  LookupAccountNameW(nullptr,service_account,nullptr,&sid_bytes,
                     nullptr,&domain_bytes,&sid_type);
  if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
     sid_bytes==0 || sid_bytes>SECURITY_MAX_SID_SIZE ||
     domain_bytes==0 || domain_bytes>1024)return false;
  std::vector<BYTE> service_sid(sid_bytes);
  std::vector<wchar_t> domain(domain_bytes);
  if(!LookupAccountNameW(nullptr,service_account,service_sid.data(),&sid_bytes,
                         domain.data(),&domain_bytes,&sid_type) ||
     !IsValidSid(service_sid.data()))return false;
  DWORD groups_bytes=0;
  GetTokenInformation(token.h,TokenGroups,nullptr,0,&groups_bytes);
  if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
     groups_bytes<sizeof(TOKEN_GROUPS) || groups_bytes>65536)return false;
  std::vector<BYTE> group_data(groups_bytes);
  if(!GetTokenInformation(token.h,TokenGroups,group_data.data(),
                          groups_bytes,&groups_bytes) ||
     groups_bytes<sizeof(TOKEN_GROUPS))return false;
  const auto* groups=reinterpret_cast<const TOKEN_GROUPS*>(group_data.data());
  const std::size_t max_groups=
      (groups_bytes-FIELD_OFFSET(TOKEN_GROUPS,Groups))/
      sizeof(SID_AND_ATTRIBUTES);
  if(groups->GroupCount==0 || groups->GroupCount>max_groups)return false;
  bool service_sid_enabled=false;
  for(DWORD i=0;i<groups->GroupCount;++i) {
    const auto& group=groups->Groups[i];
    if(group.Sid && IsValidSid(group.Sid) &&
       EqualSid(group.Sid,service_sid.data())) {
      service_sid_enabled=
          (group.Attributes&SE_GROUP_ENABLED)!=0 &&
          (group.Attributes&SE_GROUP_USE_FOR_DENY_ONLY)==0;
      break;
    }
  }
  return valid_native_broker_context({
      EqualSid(user->User.Sid,sid)!=FALSE,
      session==0 && process_session==0,
      true,
      fixed_image_matches(),
      service_sid_enabled});
}
}
bool observe_native_broker_context() noexcept {
  try {return check_context();} catch (...) {return false;}
}
} // namespace kmj::supervisor
