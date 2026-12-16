/**
 * Refract's app discovery for process-audio-capture 1.0.14.
 *
 * The build renames the upstream list function to GetAudioSessionProcessList
 * and includes this file at the end of src/win/process_manager.cpp. Capture
 * itself remains upstream's process-tree loopback capture.
 *
 * An app with a visible window is selectable before it opens an audio stream.
 * Audio-session apps without windows remain available. Browser audio services
 * are resolved to their same-executable root so later streams and replacement
 * child processes are included in the selected app's capture.
 */
#ifdef _WIN32

#include "../../include/process_manager.h"
#include "../../include/win/win_utils.h"
#include <windows.h>
#include <dwmapi.h>
#include <tlhelp32.h>
#include <map>
#include <set>
#include <string>
#include <vector>

#pragma comment(lib, "dwmapi.lib")

namespace process_manager {

std::vector<ProcessInfo> GetAudioSessionProcessList();

namespace refract_process_list {

class Handle {
public:
  explicit Handle(HANDLE value) : value_(value) {}
  ~Handle() {
    if (valid()) CloseHandle(value_);
  }
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
  bool valid() const { return value_ && value_ != INVALID_HANDLE_VALUE; }
  HANDLE get() const { return value_; }

private:
  HANDLE value_;
};

bool SamePath(const std::wstring &left, const std::wstring &right) {
  return !left.empty() && !right.empty() &&
         CompareStringOrdinal(left.c_str(), static_cast<int>(left.size()),
                              right.c_str(), static_cast<int>(right.size()),
                              TRUE) == CSTR_EQUAL;
}

struct Process {
  DWORD parent = 0;
  std::wstring path;
  FILETIME created{};
  bool loaded = false;
  bool valid = false;
};

/** A single parent snapshot, with identities queried only for candidate apps. */
class Processes {
public:
  Processes() {
    session_known_ = ProcessIdToSessionId(GetCurrentProcessId(), &session_) != FALSE;
    Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
    if (!snapshot.valid()) return;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot.get(), &entry)) {
      do {
        entries_[entry.th32ProcessID].parent = entry.th32ParentProcessID;
      } while (Process32NextW(snapshot.get(), &entry));
    }
  }

  const Process &Get(DWORD pid) {
    Process &entry = entries_[pid];
    if (entry.loaded) return entry;
    entry.loaded = true;
    DWORD session = 0;
    if (!pid || !session_known_ || !ProcessIdToSessionId(pid, &session) || session != session_)
      return entry;

    Handle handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
    if (!handle.valid()) return entry;
    // QueryFullProcessImageName supports paths longer than MAX_PATH.
    std::vector<wchar_t> path(32768);
    DWORD size = static_cast<DWORD>(path.size());
    FILETIME exited{}, kernel{}, user{};
    if (!QueryFullProcessImageNameW(handle.get(), 0, path.data(), &size) ||
        !GetProcessTimes(handle.get(), &entry.created, &exited, &kernel, &user) ||
        exited.dwLowDateTime || exited.dwHighDateTime)
      return entry;

    entry.path.assign(path.data(), size);
    entry.valid = !entry.path.empty();
    return entry;
  }

  DWORD Root(DWORD pid) {
    const Process *child = &Get(pid);
    if (!child->valid) return 0;
    std::set<DWORD> visited{pid};
    // A launcher or shell is a different executable and is never selected.
    // Creation times prevent a stale parent PID from resolving to a newer app.
    while (child->parent && visited.size() < 64 && visited.insert(child->parent).second) {
      const DWORD parent_pid = child->parent;
      const Process &parent = Get(parent_pid);
      if (!parent.valid || !SamePath(parent.path, child->path) ||
          CompareFileTime(&parent.created, &child->created) > 0)
        break;
      pid = parent_pid;
      child = &parent;
    }
    return pid;
  }

private:
  std::map<DWORD, Process> entries_;
  DWORD session_ = 0;
  bool session_known_ = false;
};

struct Windows {
  std::map<DWORD, std::vector<std::string>> owners;
  std::set<DWORD> apps;
};

BOOL CALLBACK CollectWindow(HWND window, LPARAM data) {
  if (!IsWindowVisible(window)) return TRUE;
  DWORD cloaked = 0;
  if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked)
    return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(window, &pid);
  if (pid) {
    auto &windows = *reinterpret_cast<Windows *>(data);
    // Keep owned dialogs too: sharing one must resolve to its app's sound.
    windows.owners[pid].push_back(std::to_string(reinterpret_cast<uintptr_t>(window)));
    if (!GetWindow(window, GW_OWNER) &&
        !(GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW))
      windows.apps.insert(pid);
  }
  return TRUE;
}

} // namespace refract_process_list

std::vector<ProcessInfo> GetProcessList() {
  namespace utils = audio_capture::win_utils;
  using namespace refract_process_list;
  Processes processes;
  const std::wstring own_path = processes.Get(GetCurrentProcessId()).path;
  // The desktop shell launches unrelated apps. Offering its process tree as
  // one app's sound would also capture those apps.
  DWORD shell_pid = 0;
  if (HWND shell = GetShellWindow()) GetWindowThreadProcessId(shell, &shell_pid);
  Windows windows;
  EnumWindows(CollectWindow, reinterpret_cast<LPARAM>(&windows));
  // Electron's window source ID carries the HWND. Resolve each HWND's actual
  // owner to the same process root used by loopback, never by a window title.
  std::map<DWORD, std::vector<std::string>> root_windows;
  for (const auto &entry : windows.owners) {
    const DWORD root = processes.Root(entry.first);
    if (root) {
      auto &ids = root_windows[root];
      ids.insert(ids.end(), entry.second.begin(), entry.second.end());
    }
  }

  std::vector<ProcessInfo> result;
  std::set<DWORD> added;
  const auto append = [&](DWORD pid, const ProcessInfo *session) {
    const DWORD root = processes.Root(pid);
    if (!root || root == GetCurrentProcessId() || root == shell_pid || added.count(root)) return;
    const Process &identity = processes.Get(root);
    if (SamePath(identity.path, own_path)) return;

    try {
      ProcessInfo app{};
      // Preserve session metadata for audio-only apps. Windowed apps use a
      // stable product name whether or not their sound is currently playing.
      if (session && root == pid) app = *session;
      app.pid = root;
      app.windowIds = root_windows[root];
      app.path = utils::WStringToString(identity.path);
      if (app.name.empty()) app.name = utils::GetApplicationDisplayName(root);
      if (app.description.empty()) app.description = utils::GetProcessDescription(root);
      if (app.icon.data.empty()) app.icon = utils::ExtractIconFromFile(app.path);
      if (app.icon.data.empty() && session) app.icon = session->icon;
      result.push_back(std::move(app));
      added.insert(root);
    } catch (...) {
      // A closing or inaccessible app must not hide the remaining apps.
    }
  };

  for (DWORD pid : windows.apps) append(pid, nullptr);

  // A machine without an active audio endpoint must still list its windows.
  // Upstream's early return or a failed session lookup cannot suppress them.
  try {
    for (const auto &session : GetAudioSessionProcessList()) append(session.pid, &session);
  } catch (...) {
  }
  return result;
}

} // namespace process_manager

#endif // _WIN32
