/* Original narrow allocation shim for the freestanding x64 fixture build.
 * The plugin itself remains the unchanged, pinned upstream source.
 */
#include <cstddef>
extern "C" void *GetProcessHeap();
extern "C" void *HeapAlloc(void *,unsigned int,std::size_t);
extern "C" int HeapFree(void *,unsigned int,void *);
void *operator new(std::size_t size){return HeapAlloc(GetProcessHeap(),8,size);}
void operator delete(void *value,std::size_t){if(value)HeapFree(GetProcessHeap(),0,value);}
extern "C" int DllMain(void *,unsigned int,void *){return 1;}
