/* Original minimal Windows x64 console probe. No CRT, plugins or DSP.
 * Only execute the generated PE inside the isolated browser guest.
 */
typedef void *Handle;
extern Handle GetStdHandle(unsigned int selector);
extern int WriteFile(Handle file,const void *data,unsigned int bytes,unsigned int *written,void *overlapped);
extern void ExitProcess(unsigned int status) __attribute__((noreturn));
void mainCRTStartup(void){
    static const char message[]="WR-X64-PE-SMOKE: Windows kernel32 imports executed\r\n";
    unsigned int written=0;
    int ok=WriteFile(GetStdHandle((unsigned int)-11),message,sizeof(message)-1,&written,(void*)0);
    ExitProcess(ok&&written==sizeof(message)-1?42:43);
}
