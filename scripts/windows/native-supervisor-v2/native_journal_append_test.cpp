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
    require(append_native_journal_record(f.file,ready,pending)==R::flushed_readback_matches);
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
    std::cout<<"NATIVE_JOURNAL_APPEND_FLUSH_READBACK=PASS\n";
    return 0;
  }catch(...){
    std::cerr<<"NATIVE_JOURNAL_APPEND_FLUSH_READBACK=FAIL\n";
    return 1;
  }
}
