#pragma once

// Windows toasts through the WinRT ABI (WRL), apart from Qt: Qt's `signals`
// and `emit` macros collide with the WinRT headers, so this unit includes
// no Qt header. The toast is silent (the app plays its own chime), like the
// desktop app's (tauri-winrt-notification with no sound).

#include <chrono>
#include <functional>
#include <string>

namespace toast {

struct Content
{
  std::wstring title;
  // The server or channel; omitted when empty.
  std::wstring summary;
  std::wstring body;
  // Replaces an earlier toast with the same tag (at most 64 characters).
  std::wstring tag;
  // A message toast: an inline Reply box (with Send) and Mark as read
  // (desktop-toasts.ts MESSAGE_ACTION_TYPE_ID).
  bool messageActions = false;
};

// What a click on the toast asked for.
enum class Action
{
  Open,      // the toast itself
  Reply,     // Send next to the reply box; `reply` holds the text
  MarkRead,  // Mark as read
  VoiceJoin, // Join on a voice join toast
};

// Shows a toast as `aumid`. `activated` runs on a WinRT thread when the
// toast or one of its buttons is clicked while this process lives (the
// window may be hidden in the tray). Returns false (and logs to stderr)
// when Windows refuses it.
bool show(const std::wstring& aumid, const Content& content,
          std::function<void(Action action, const std::wstring& reply)> activated);

// The action a toast's activation arguments name ("action=reply" and so
// on); anything else opens.
Action parseAction(const std::wstring& arguments);

// A voice join toast: one per channel (the tag), all in one group, silent.
// Its title and body are bound, so a later join rewrites them in place with
// no new pop-up (updateVoiceJoin).
struct VoiceJoin
{
  // `voice-join:{channelId}` (at most 64 characters).
  std::wstring tag;
  std::wstring title;
  std::wstring body;
  // A local PNG for the app-logo override (the first joiner's face); empty
  // for none.
  std::wstring logo;
  // The Join button; left out while in a call.
  bool join = true;
  // The sequence number the first data carries (see updateVoiceJoin).
  unsigned sequence = 1;
};

// What happened to a voice join toast, on a WinRT thread.
enum class VoiceEvent
{
  Open,      // its body was clicked
  Join,      // Join was clicked
  Dismissed, // the user dismissed it (not a banner that timed out)
};

// Shows the toast; it leaves the notification centre by itself after
// `expiresMinutes`. Returns false (and logs) when Windows refuses it.
bool showVoiceJoin(const std::wstring& aumid, const VoiceJoin& content,
                   int expiresMinutes,
                   std::function<void(VoiceEvent event)> happened);

enum class UpdateResult
{
  Updated,
  // Not in the notification centre any more: the user dismissed it.
  NotFound,
  Failed,
};

// Rewrites the title and body of the toast with `tag` in place. Windows
// ignores a sequence number that is not above the last one.
UpdateResult updateVoiceJoin(const std::wstring& aumid,
                             const std::wstring& tag,
                             const std::wstring& title,
                             const std::wstring& body, unsigned sequence);

// Takes one voice join toast (by tag) out of the notification centre.
void removeVoiceJoin(const std::wstring& aumid, const std::wstring& tag);

// The groups clear() takes down.
enum Groups : unsigned
{
  Messages = 1,
  VoiceJoins = 2,
};

// Takes every toast of `groups` out of the notification centre; with
// Messages, also releases the toasts kept for activation. Waits at most
// `wait` for Windows, so a stuck notification service never holds up a
// sign-out or a quit.
void clear(const std::wstring& aumid, unsigned groups,
           std::chrono::milliseconds wait);

// Releases the toasts kept for activation. Call before COM goes away
// (aboutToQuit), not from a static destructor.
void shutdown();

} // namespace toast
