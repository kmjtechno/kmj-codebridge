#include "native_journal_append.hpp"
#include <iostream>
#include <stdexcept>
#include <string>

using namespace kmj::supervisor;
namespace {
void require(bool v) {
  if(!v)throw std::runtime_error("NATIVE_JOURNAL_APPEND_TEST_FAILED");
}
struct Fixture {
  wchar_t path[MAX_PATH]{};
  HANDLE file=INVALID_HANDLE_VALUE;
  ~Fixture(){
    if(file!=INVALID_HANDLE_VALUE)CloseHandle(file);
    if(path[0])DeleteFileW(path);
  }
  void close(){
    require(CloseHandle(file)!=FALSE);
    file=INVALID_HANDLE_VALUE;
  }
  void open(DWORD access){
    file=CreateFileW(path,access,0,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    require(file!=INVALID_HANDLE_VALUE);
  }
};
}
int main(){
  try{
    using R=NativeJournalAppendResult;
    const auto a=std::string(40,'a'),b=std::string(40,'b');
    const std::string prefix="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\",\"active\":{\"sequence\":61,\"revision\":\""+a+"\"},\"highestAcceptedSequence\":";
    const std::string ready=prefix+"61,\"state\":\"READY\"}\n";
    const std::string pending=prefix+"62,\"state\":\"PENDING\",\"candidate\":{\"sequence\":62,\"revision\":\""+b+"\",\"archiveSha256\":\""+std::string(64,'c')+"\",\"manifestSha256\":\""+std::string(64,'d')+"\",\"archiveBytes\":512}}\n";
    const std::string activated="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\",\"active\":{\"sequence\":62,\"revision\":\""+b+"\"},\"highestAcceptedSequence\":62,\"state\":\"READY\"}\n";
    using C=NativeJournalCrashObservation;
    require(classify_native_journal_crash_bytes(ready,ready,pending)==C::exact_prior_bytes_only);
    require(classify_native_journal_crash_bytes(ready+pending,ready,pending)==C::exact_complete_record_only);
    for(std::size_t i=1;i<pending.size();++i){
      require(classify_native_journal_crash_bytes(ready+pending.substr(0,i),ready,pending)==C::exact_partial_record_prefix_only);
    }
    require(classify_native_journal_crash_bytes(ready+pending+activated,ready,pending)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready.substr(0,ready.size()-1),ready,pending)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready+"X",ready,pending)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready,ready,activated)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready,ready,pending+activated)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready+pending.substr(0,pending.size()-1)+"X",ready,pending)==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(ready,ready,"")==C::unavailable_or_untrusted);
    require(classify_native_journal_crash_bytes(std::string(1024*1024+1,'X'),ready,pending)==C::unavailable_or_untrusted);
    require(observe_native_journal_crash_bytes(INVALID_HANDLE_VALUE,ready,pending)==C::unavailable_or_untrusted);
    wchar_t temp[MAX_PATH]{};
    const DWORD len=GetTempPathW(MAX_PATH,temp);
    require(len>0 && len<MAX_PATH);
    Fixture f;
    require(GetTempFileNameW(temp,L"kmj",0,f.path)!=0);
    f.open(GENERIC_READ|GENERIC_WRITE);
    DWORD n=0;
    require(WriteFile(f.file,ready.data(),static_cast<DWORD>(ready.size()),&n,nullptr)!=FALSE &&
        n==ready.size() && FlushFileBuffers(f.file));
    require(append_native_journal_record(f.file,ready,activated)==R::rejected_before_write);
    require(append_native_journal_record(f.file,ready,pending+activated)==R::rejected_before_write);
    require(observe_native_journal_crash_bytes(f.file,ready,pending)==C::exact_prior_bytes_only);
    require(append_native_journal_record(f.file,ready,pending)==R::flushed_readback_matches);
    require(observe_native_journal_crash_bytes(f.file,ready,pending)==C::exact_complete_record_only);
    require(append_native_journal_record(f.file,ready,pending)==R::rejected_before_write);
    require(append_native_journal_record(f.file,ready+pending,pending)==R::rejected_before_write);
    f.close();
    f.open(GENERIC_READ);
    require(append_native_journal_record(f.file,ready+pending,activated)==R::recovery_required);
    f.close();
    f.open(GENERIC_READ|GENERIC_WRITE);
    require(append_native_journal_record(f.file,ready+pending,activated)==R::flushed_readback_matches);
    require(append_native_journal_record(f.file,ready+pending,activated)==R::rejected_before_write);
    require(append_native_journal_record(INVALID_HANDLE_VALUE,ready,pending)==R::rejected_before_write);
    // Simulate a torn next append in the disposable fixture only.
    const std::string before=ready+pending+activated;
    const std::string next="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\",\"active\":{\"sequence\":62,\"revision\":\""+b+"\"},\"highestAcceptedSequence\":63,\"state\":\"PENDING\",\"candidate\":{\"sequence\":63,\"revision\":\""+a+"\",\"archiveSha256\":\""+std::string(64,'c')+"\",\"manifestSha256\":\""+std::string(64,'d')+"\",\"archiveBytes\":512}}\n";
    LARGE_INTEGER end{};
    require(SetFilePointerEx(f.file,end,nullptr,FILE_END)!=FALSE);
    const auto partial=next.substr(0,next.size()/2);
    require(WriteFile(f.file,partial.data(),static_cast<DWORD>(partial.size()),&n,nullptr)!=FALSE &&
        n==partial.size() && FlushFileBuffers(f.file));
    require(observe_native_journal_crash_bytes(f.file,before,next)==C::exact_partial_record_prefix_only);
    require(observe_native_journal_crash_bytes(f.file,before,next)==C::exact_partial_record_prefix_only);
    // At the byte cap, PENDING and READY fit but ROLLED_BACK does not.
    // The reservation must be rejected before mutating the existing file.
    auto row=[&](int seq,bool reserve) {
      const auto rev=std::string(40,seq%2?'a':'b');
      const auto newer=std::string(40,seq%2?'b':'a');
      auto result="{\"schema\":1,\"device\":\"d\",\"project\":\"p\",\"active\":{\"sequence\":"+std::to_string(seq)+",\"revision\":\""+rev+"\"},\"highestAcceptedSequence\":"+std::to_string(seq+(reserve?1:0));
      if(!reserve)return result+",\"state\":\"READY\"}\n";
      return result+",\"state\":\"PENDING\",\"candidate\":{\"sequence\":"+std::to_string(seq+1)+",\"revision\":\""+newer+"\",\"archiveSha256\":\""+std::string(64,'c')+"\",\"manifestSha256\":\""+std::string(64,'d')+"\",\"archiveBytes\":1}}\n";
    };
    std::string full=row(1,false);
    for(int seq=1;seq<=1738;++seq)full+=row(seq,true)+row(seq+1,false);
    const auto last=row(1739,true);
    require(full.size()+last.size()<=1024*1024);
    require(full.size()+last.size()+row(1740,false).size()<=1024*1024);
    require(full.size()+last.size()+last.size()+4>1024*1024);
    Fixture capped;
    require(GetTempFileNameW(temp,L"kmj",0,capped.path)!=0);
    capped.open(GENERIC_READ|GENERIC_WRITE);
    require(WriteFile(capped.file,full.data(),static_cast<DWORD>(full.size()),&n,nullptr)!=FALSE &&
        n==full.size() && FlushFileBuffers(capped.file));
    require(append_native_journal_record(capped.file,full,last)==R::rejected_before_write);
    require(observe_native_journal_crash_bytes(capped.file,full,last)==C::exact_prior_bytes_only);
    std::cout<<"NATIVE_JOURNAL_APPEND_FLUSH_READBACK=PASS\n";
    return 0;
  }catch(...){
    std::cerr<<"NATIVE_JOURNAL_APPEND_FLUSH_READBACK=FAIL\n";
    return 1;
  }
}
