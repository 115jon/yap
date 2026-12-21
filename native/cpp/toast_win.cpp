#include "toast_win.h"

// The WinRT ABI through WRL, not C++/WinRT: the static Qt was built with
// another C++/WinRT version, and the linker refuses to mix two (their
// inline code would collide).

#include <cstdio>
#include <deque>
#include <future>
#include <mutex>
#include <thread>

#include <roapi.h>
#include <windows.data.xml.dom.h>
#include <windows.foundation.collections.h>
#include <windows.ui.notifications.h>
#include <wrl/client.h>
#include <wrl/event.h>
#include <wrl/wrappers/corewrappers.h>

using ABI::Windows::Data::Xml::Dom::IXmlDocument;
using ABI::Windows::Data::Xml::Dom::IXmlDocumentIO;
using ABI::Windows::Foundation::IPropertyValue;
using ABI::Windows::Foundation::ITypedEventHandler;
using ABI::Windows::Foundation::Collections::IPropertySet;
using ABI::Windows::UI::Notifications::IToastActivatedEventArgs;
using ABI::Windows::UI::Notifications::INotificationData;
using ABI::Windows::UI::Notifications::IToastActivatedEventArgs2;
using ABI::Windows::UI::Notifications::IToastDismissedEventArgs;
using ABI::Windows::UI::Notifications::IToastNotification4;
using ABI::Windows::UI::Notifications::IToastNotificationHistory;
using ABI::Windows::UI::Notifications::IToastNotificationManagerStatics2;
using ABI::Windows::UI::Notifications::IToastNotifier2;
using ABI::Windows::UI::Notifications::ToastDismissedEventArgs;
using ABI::Windows::UI::Notifications::IToastNotification;
using ABI::Windows::UI::Notifications::IToastNotification2;
using ABI::Windows::UI::Notifications::IToastNotificationFactory;
using ABI::Windows::UI::Notifications::IToastNotificationManagerStatics;
using ABI::Windows::UI::Notifications::IToastNotifier;
using ABI::Windows::UI::Notifications::ToastNotification;
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Wrappers::HString;
using Microsoft::WRL::Wrappers::HStringReference;
using StringMap = ABI::Windows::Foundation::Collections::IMap<HSTRING, IInspectable*>;

using ActivatedHandler = ITypedEventHandler<ToastNotification*, IInspectable*>;
using DismissedHandler =
  ITypedEventHandler<ToastNotification*, ToastDismissedEventArgs*>;
using TextMap = ABI::Windows::Foundation::Collections::IMap<HSTRING, HSTRING>;

namespace {

// Toasts stay alive (with their handler) while they may still be clicked;
// a toast object that is released no longer reports activation.
constexpr std::size_t kKept = 32;

// A shown toast and its Activated registration. The registration keeps the
// toast (and the platform's objects behind it: ~2.6 kernel handles a toast)
// alive by itself, so dropping one unregisters it first; without that every
// toast ever shown stayed (docs/PERFORMANCE.md, pass 4).
struct Kept
{
  ComPtr<IToastNotification> notification;
  EventRegistrationToken token{};
  EventRegistrationToken dismissed{};

  Kept(ComPtr<IToastNotification> n, EventRegistrationToken t,
       EventRegistrationToken d = {})
    : notification(std::move(n))
    , token(t)
    , dismissed(d)
  {
  }
  Kept(Kept&&) = default;
  Kept& operator=(Kept&&) = default;
  Kept(const Kept&) = delete;
  Kept& operator=(const Kept&) = delete;
  ~Kept()
  {
    if (!notification)
      return;
    if (token.value != 0)
      notification->remove_Activated(token);
    if (dismissed.value != 0)
      notification->remove_Dismissed(dismissed);
  }
};

std::mutex g_lock;
std::deque<Kept> g_kept;

std::wstring escape(const std::wstring& text)
{
  std::wstring out;
  out.reserve(text.size());
  for (wchar_t c : text) {
    switch (c) {
      case L'&': out += L"&amp;"; break;
      case L'<': out += L"&lt;"; break;
      case L'>': out += L"&gt;"; break;
      case L'"': out += L"&quot;"; break;
      case L'\'': out += L"&apos;"; break;
      default:
        // XML 1.0 allows no other control characters.
        if (c >= 0x20 || c == L'\t' || c == L'\n' || c == L'\r')
          out += c;
    }
  }
  return out;
}

// The reply box's input id, read back from the activation's user input.
constexpr wchar_t kReplyInput[] = L"reply";

std::wstring xml(const toast::Content& content)
{
  std::wstring out =
    L"<toast launch=\"action=open\"><visual><binding template=\"ToastGeneric\">";
  out += L"<text hint-maxLines=\"1\">" + escape(content.title) + L"</text>";
  if (!content.summary.empty())
    out += L"<text hint-maxLines=\"1\">" + escape(content.summary) + L"</text>";
  out += L"<text>" + escape(content.body) + L"</text>";
  out += L"</binding></visual>";
  if (content.messageActions) {
    // desktop-toasts.ts: Reply (a text box, "Send") and Mark as Read. The
    // activation is "foreground" (the in-process Activated event fires
    // for it); the handler decides whether the window shows.
    out += L"<actions>";
    out += L"<input id=\"";
    out += kReplyInput;
    out += L"\" type=\"text\" placeHolderContent=\"Type your reply...\"/>";
    out += L"<action content=\"Send\" arguments=\"action=reply\" "
           L"activationType=\"foreground\" hint-inputId=\"";
    out += kReplyInput;
    out += L"\"/>";
    out += L"<action content=\"Mark as Read\" arguments=\"action=mark-read\" "
           L"activationType=\"foreground\"/>";
    out += L"</actions>";
  }
  out += L"<audio silent=\"true\"/></toast>";
  return out;
}

std::wstring fromHstring(HSTRING value)
{
  UINT32 length = 0;
  const wchar_t* raw = WindowsGetStringRawBuffer(value, &length);
  return raw ? std::wstring(raw, length) : std::wstring();
}

// The text typed in the reply box, if any.
std::wstring replyText(IInspectable* args)
{
  ComPtr<IInspectable> inspectable(args);
  ComPtr<IToastActivatedEventArgs2> withInput;
  ComPtr<IPropertySet> input;
  ComPtr<StringMap> map;
  if (!args || FAILED(inspectable.As(&withInput)) ||
      FAILED(withInput->get_UserInput(&input)) || !input ||
      FAILED(input.As(&map)))
    return {};
  boolean has = false;
  HStringReference key(kReplyInput);
  if (FAILED(map->HasKey(key.Get(), &has)) || !has)
    return {};
  ComPtr<IInspectable> value;
  ComPtr<IPropertyValue> property;
  HString text;
  if (FAILED(map->Lookup(key.Get(), &value)) || !value ||
      FAILED(value.As(&property)) ||
      FAILED(property->GetString(text.GetAddressOf())))
    return {};
  return fromHstring(text.Get());
}

std::wstring activationArguments(IInspectable* args)
{
  ComPtr<IInspectable> inspectable(args);
  ComPtr<IToastActivatedEventArgs> activated;
  HString arguments;
  if (!args || FAILED(inspectable.As(&activated)) ||
      FAILED(activated->get_Arguments(arguments.GetAddressOf())))
    return {};
  return fromHstring(arguments.Get());
}

bool failed(HRESULT hr, const char* step)
{
  if (SUCCEEDED(hr))
    return false;
  std::fprintf(stderr, "[toast] %s failed: 0x%08lx\n", step,
               static_cast<unsigned long>(hr));
  return true;
}


// Message toasts and voice join toasts: a group each, so the app can clear
// them all at once.
constexpr wchar_t kMessageGroup[] = L"messages";
constexpr wchar_t kVoiceGroup[] = L"voice-join";

// Test runs (YAP_NO_TOASTS): nothing reaches the desktop; what would be
// shown or rewritten is logged instead.
bool toastsOff()
{
  static const bool off = GetEnvironmentVariableW(L"YAP_NO_TOASTS", nullptr, 0) > 0;
  return off;
}

// YAP_TEST_TOAST_ACTION=voice:gone: an update finds no toast, as after the
// user dismissed it (the toasts are off in those runs).
bool pretendGone()
{
  wchar_t value[16] = {};
  const DWORD n = GetEnvironmentVariableW(L"YAP_TEST_TOAST_ACTION", value, 16);
  return n > 0 && n < 16 && std::wstring(value) == L"voice:gone";
}

// YAP_TEST_TOAST_ACTION=voice:fail-update: the first rewrite of a toast
// reports a failure (with real toasts: the fresh toast that replaces it).
bool pretendFailedUpdate()
{
  static bool spent = false;
  wchar_t value[24] = {};
  const DWORD n = GetEnvironmentVariableW(L"YAP_TEST_TOAST_ACTION", value, 24);
  if (spent || n == 0 || n >= 24 || std::wstring(value) != L"voice:fail-update")
    return false;
  spent = true;
  return true;
}

// The notification for `text`, no event handlers yet.
bool create(const std::wstring& text, ComPtr<IToastNotification>& notification)
{
  ComPtr<IInspectable> inspectable;
  HRESULT hr = RoActivateInstance(
    HStringReference(RuntimeClass_Windows_Data_Xml_Dom_XmlDocument).Get(),
    &inspectable);
  if (failed(hr, "XmlDocument"))
    return false;
  ComPtr<IXmlDocument> document;
  ComPtr<IXmlDocumentIO> io;
  if (failed(inspectable.As(&document), "IXmlDocument") ||
      failed(document.As(&io), "IXmlDocumentIO"))
    return false;
  if (failed(io->LoadXml(HStringReference(text.c_str()).Get()), "LoadXml"))
    return false;
  ComPtr<IToastNotificationFactory> factory;
  hr = RoGetActivationFactory(
    HStringReference(RuntimeClass_Windows_UI_Notifications_ToastNotification)
      .Get(),
    IID_PPV_ARGS(&factory));
  return !failed(hr, "ToastNotification factory") &&
         !failed(factory->CreateToastNotification(document.Get(), &notification),
                 "CreateToastNotification");
}

ComPtr<IToastNotifier> notifierFor(const std::wstring& aumid)
{
  ComPtr<IToastNotificationManagerStatics> manager;
  ComPtr<IToastNotifier> notifier;
  HRESULT hr = RoGetActivationFactory(
    HStringReference(
      RuntimeClass_Windows_UI_Notifications_ToastNotificationManager)
      .Get(),
    IID_PPV_ARGS(&manager));
  if (failed(hr, "ToastNotificationManager") ||
      failed(manager->CreateToastNotifierWithId(
               HStringReference(aumid.c_str()).Get(), &notifier),
             "CreateToastNotifierWithId"))
    return {};
  return notifier;
}

// The bound text of a voice join toast: `{title}` and `{body}`.
ComPtr<INotificationData> boundText(const std::wstring& title,
                                    const std::wstring& body, unsigned sequence)
{
  ComPtr<IInspectable> inspectable;
  ComPtr<INotificationData> data;
  ComPtr<TextMap> values;
  if (failed(RoActivateInstance(
               HStringReference(RuntimeClass_Windows_UI_Notifications_NotificationData)
                 .Get(),
               &inspectable),
             "NotificationData") ||
      failed(inspectable.As(&data), "INotificationData") ||
      failed(data->get_Values(&values), "Values"))
    return {};
  boolean replaced = false;
  if (failed(values->Insert(HStringReference(L"title").Get(),
                            HStringReference(title.c_str()).Get(), &replaced),
             "Insert title") ||
      failed(values->Insert(HStringReference(L"body").Get(),
                            HStringReference(body.c_str()).Get(), &replaced),
             "Insert body") ||
      failed(data->put_SequenceNumber(sequence), "SequenceNumber"))
    return {};
  return data;
}

// "file:///C:/dir/face.png" for a local path.
std::wstring fileUri(const std::wstring& path)
{
  std::wstring out = L"file:///";
  for (wchar_t c : path)
    out += c == L'\\' ? L'/' : c;
  return out;
}

std::wstring voiceXml(const toast::VoiceJoin& content)
{
  std::wstring out =
    L"<toast launch=\"action=open\"><visual><binding template=\"ToastGeneric\">";
  if (!content.logo.empty())
    out += L"<image placement=\"appLogoOverride\" src=\"" +
           escape(fileUri(content.logo)) + L"\"/>";
  out += L"<text hint-maxLines=\"1\">{title}</text><text>{body}</text>";
  out += L"</binding></visual>";
  if (content.join)
    out += L"<actions><action content=\"Join\" arguments=\"action=voice-join\" "
           L"activationType=\"foreground\"/></actions>";
  out += L"<audio silent=\"true\"/></toast>";
  return out;
}

void removeGroups(const std::wstring& aumid, unsigned groups)
{
  ComPtr<IToastNotificationManagerStatics> manager;
  ComPtr<IToastNotificationManagerStatics2> withHistory;
  ComPtr<IToastNotificationHistory> history;
  if (FAILED(RoGetActivationFactory(
        HStringReference(
          RuntimeClass_Windows_UI_Notifications_ToastNotificationManager)
          .Get(),
        IID_PPV_ARGS(&manager))) ||
      FAILED(manager.As(&withHistory)) ||
      FAILED(withHistory->get_History(&history)))
    return;
  const HStringReference app(aumid.c_str());
  if (groups & toast::Messages)
    history->RemoveGroupWithId(HStringReference(kMessageGroup).Get(), app.Get());
  if (groups & toast::VoiceJoins)
    history->RemoveGroupWithId(HStringReference(kVoiceGroup).Get(), app.Get());
}

} // namespace

namespace toast {

Action parseAction(const std::wstring& arguments)
{
  if (arguments == L"action=reply")
    return Action::Reply;
  if (arguments == L"action=mark-read")
    return Action::MarkRead;
  if (arguments == L"action=voice-join")
    return Action::VoiceJoin;
  return Action::Open;
}

bool show(const std::wstring& aumid, const Content& content,
          std::function<void(Action action, const std::wstring& reply)> activated)
{
  ComPtr<IInspectable> inspectable;
  HRESULT hr = RoActivateInstance(
    HStringReference(RuntimeClass_Windows_Data_Xml_Dom_XmlDocument).Get(),
    &inspectable);
  if (failed(hr, "XmlDocument"))
    return false;
  ComPtr<IXmlDocument> document;
  ComPtr<IXmlDocumentIO> io;
  if (failed(inspectable.As(&document), "IXmlDocument") ||
      failed(document.As(&io), "IXmlDocumentIO"))
    return false;
  const std::wstring text = xml(content);
  if (failed(io->LoadXml(HStringReference(text.c_str()).Get()), "LoadXml"))
    return false;

  ComPtr<IToastNotificationFactory> factory;
  ComPtr<IToastNotification> notification;
  hr = RoGetActivationFactory(
    HStringReference(RuntimeClass_Windows_UI_Notifications_ToastNotification)
      .Get(),
    IID_PPV_ARGS(&factory));
  if (failed(hr, "ToastNotification factory") ||
      failed(factory->CreateToastNotification(document.Get(), &notification),
             "CreateToastNotification"))
    return false;

  ComPtr<IToastNotification2> tagged;
  if (SUCCEEDED(notification.As(&tagged))) {
    tagged->put_Group(HStringReference(kMessageGroup).Get());
    if (!content.tag.empty()) {
      const std::wstring tag = content.tag.substr(0, 64);
      tagged->put_Tag(HStringReference(tag.c_str()).Get());
    }
  }

  EventRegistrationToken token{};
  hr = notification->add_Activated(
    Callback<ActivatedHandler>(
      [activated](IToastNotification*, IInspectable* args) -> HRESULT {
        if (!activated)
          return S_OK;
        const Action action = parseAction(activationArguments(args));
        activated(action,
                  action == Action::Reply ? replyText(args) : std::wstring());
        return S_OK;
      })
      .Get(),
    &token);
  failed(hr, "add_Activated");
  // Unregisters on every way out unless it is kept below.
  Kept kept(notification, SUCCEEDED(hr) ? token : EventRegistrationToken{});

  // YAP_NO_TOASTS (test runs, the soak): everything but the Show itself,
  // so nothing reaches the desktop.
  static const bool off = GetEnvironmentVariableW(L"YAP_NO_TOASTS", nullptr, 0) > 0;
  if (off)
    return true;

  ComPtr<IToastNotificationManagerStatics> manager;
  ComPtr<IToastNotifier> notifier;
  hr = RoGetActivationFactory(
    HStringReference(
      RuntimeClass_Windows_UI_Notifications_ToastNotificationManager)
      .Get(),
    IID_PPV_ARGS(&manager));
  if (failed(hr, "ToastNotificationManager") ||
      failed(manager->CreateToastNotifierWithId(
               HStringReference(aumid.c_str()).Get(), &notifier),
             "CreateToastNotifierWithId") ||
      failed(notifier->Show(notification.Get()), "Show"))
    return false;

  std::lock_guard guard(g_lock);
  g_kept.push_back(std::move(kept));
  while (g_kept.size() > kKept)
    g_kept.pop_front();
  return true;
}

bool showVoiceJoin(const std::wstring& aumid, const VoiceJoin& content,
                   int expiresMinutes,
                   std::function<void(VoiceEvent event)> happened)
{
  const std::wstring text = voiceXml(content);
  ComPtr<IToastNotification> notification;
  if (!create(text, notification))
    return false;

  const std::wstring tag = content.tag.substr(0, 64);
  ComPtr<IToastNotification2> tagged;
  if (SUCCEEDED(notification.As(&tagged))) {
    tagged->put_Group(HStringReference(kVoiceGroup).Get());
    tagged->put_Tag(HStringReference(tag.c_str()).Get());
  }
  ComPtr<IToastNotification4> withData;
  const ComPtr<INotificationData> data =
    boundText(content.title, content.body, content.sequence);
  if (!data || failed(notification.As(&withData), "IToastNotification4") ||
      failed(withData->put_Data(data.Get()), "put_Data"))
    return false;

  // It leaves the notification centre by itself: a join nobody saw does not
  // sit there for good. (DateTime ticks are FILETIME's, 100 ns from 1601.)
  {
    FILETIME now{};
    GetSystemTimeAsFileTime(&now);
    ULARGE_INTEGER ticks{};
    ticks.LowPart = now.dwLowDateTime;
    ticks.HighPart = now.dwHighDateTime;
    ticks.QuadPart += static_cast<ULONGLONG>(expiresMinutes) * 60ULL * 10000000ULL;
    ComPtr<ABI::Windows::Foundation::IPropertyValueStatics> values;
    ComPtr<IInspectable> when;
    ComPtr<ABI::Windows::Foundation::IReference<ABI::Windows::Foundation::DateTime>>
      reference;
    ABI::Windows::Foundation::DateTime stamp{};
    stamp.UniversalTime = static_cast<INT64>(ticks.QuadPart);
    if (SUCCEEDED(RoGetActivationFactory(
          HStringReference(RuntimeClass_Windows_Foundation_PropertyValue).Get(),
          IID_PPV_ARGS(&values))) &&
        SUCCEEDED(values->CreateDateTime(stamp, &when)) &&
        SUCCEEDED(when.As(&reference)))
      notification->put_ExpirationTime(reference.Get());
  }

  EventRegistrationToken activatedToken{};
  HRESULT hr = notification->add_Activated(
    Callback<ActivatedHandler>(
      [happened](IToastNotification*, IInspectable* args) -> HRESULT {
        if (happened)
          happened(parseAction(activationArguments(args)) == Action::VoiceJoin
                     ? VoiceEvent::Join
                     : VoiceEvent::Open);
        return S_OK;
      })
      .Get(),
    &activatedToken);
  failed(hr, "add_Activated");
  EventRegistrationToken dismissedToken{};
  hr = notification->add_Dismissed(
    Callback<DismissedHandler>(
      [happened](IToastNotification*, IToastDismissedEventArgs* args) -> HRESULT {
        // Only the user's own dismissal: a banner that timed out stays in
        // the notification centre and can still be rewritten.
        ABI::Windows::UI::Notifications::ToastDismissalReason reason{};
        if (happened && args && SUCCEEDED(args->get_Reason(&reason)) &&
            reason == ABI::Windows::UI::Notifications::ToastDismissalReason_UserCanceled)
          happened(VoiceEvent::Dismissed);
        return S_OK;
      })
      .Get(),
    &dismissedToken);
  failed(hr, "add_Dismissed");
  Kept kept(notification, SUCCEEDED(hr) ? activatedToken : EventRegistrationToken{},
            SUCCEEDED(hr) ? dismissedToken : EventRegistrationToken{});

  if (toastsOff()) {
    std::fprintf(stderr, "[toast] voice-join show (off) tag=%ls seq=%u xml=%ls\n",
                 tag.c_str(), content.sequence, text.c_str());
    std::fprintf(stderr, "[toast] voice-join data title=\"%ls\" body=\"%ls\"\n",
                 content.title.c_str(), content.body.c_str());
    return true;
  }
  const ComPtr<IToastNotifier> notifier = notifierFor(aumid);
  if (!notifier || failed(notifier->Show(notification.Get()), "Show"))
    return false;

  std::lock_guard guard(g_lock);
  g_kept.push_back(std::move(kept));
  while (g_kept.size() > kKept)
    g_kept.pop_front();
  return true;
}

UpdateResult updateVoiceJoin(const std::wstring& aumid,
                             const std::wstring& tag,
                             const std::wstring& title,
                             const std::wstring& body, unsigned sequence)
{
  if (toastsOff()) {
    const bool gone = pretendGone();
    std::fprintf(stderr,
                 "[toast] voice-join update (off) tag=%ls seq=%u -> %s "
                 "title=\"%ls\" body=\"%ls\"\n",
                 tag.c_str(), sequence, gone ? "not found" : "updated",
                 title.c_str(), body.c_str());
    return gone ? UpdateResult::NotFound : UpdateResult::Updated;
  }
  if (pretendFailedUpdate()) {
    std::fprintf(stderr, "[toast] voice-join update (test) tag=%ls -> failed\n",
                 tag.c_str());
    return UpdateResult::Failed;
  }
  const ComPtr<INotificationData> data = boundText(title, body, sequence);
  const ComPtr<IToastNotifier> notifier = notifierFor(aumid);
  ComPtr<IToastNotifier2> updater;
  if (!data || !notifier || failed(notifier.As(&updater), "IToastNotifier2"))
    return UpdateResult::Failed;
  const std::wstring capped = tag.substr(0, 64);
  ABI::Windows::UI::Notifications::NotificationUpdateResult result{};
  if (failed(updater->UpdateWithTagAndGroup(
               data.Get(), HStringReference(capped.c_str()).Get(),
               HStringReference(kVoiceGroup).Get(), &result),
             "UpdateWithTagAndGroup"))
    return UpdateResult::Failed;
  std::fprintf(stderr, "[toast] voice-join UpdateWithTagAndGroup result=%d (%s)\n",
               static_cast<int>(result),
               result == ABI::Windows::UI::Notifications::NotificationUpdateResult_Succeeded
                 ? "succeeded"
                 : result == ABI::Windows::UI::Notifications::
                               NotificationUpdateResult_NotificationNotFound
                     ? "not found"
                     : "failed");
  switch (result) {
    case ABI::Windows::UI::Notifications::NotificationUpdateResult_Succeeded:
      return UpdateResult::Updated;
    case ABI::Windows::UI::Notifications::NotificationUpdateResult_NotificationNotFound:
      return UpdateResult::NotFound;
    default:
      return UpdateResult::Failed;
  }
}

void removeVoiceJoin(const std::wstring& aumid, const std::wstring& tag)
{
  if (toastsOff()) {
    std::fprintf(stderr, "[toast] voice-join remove (off) tag=%ls\n", tag.c_str());
    return;
  }
  ComPtr<IToastNotificationManagerStatics> manager;
  ComPtr<IToastNotificationManagerStatics2> withHistory;
  ComPtr<IToastNotificationHistory> history;
  const std::wstring capped = tag.substr(0, 64);
  if (SUCCEEDED(RoGetActivationFactory(
        HStringReference(
          RuntimeClass_Windows_UI_Notifications_ToastNotificationManager)
          .Get(),
        IID_PPV_ARGS(&manager))) &&
      SUCCEEDED(manager.As(&withHistory)) &&
      SUCCEEDED(withHistory->get_History(&history)))
    history->RemoveGroupedTagWithId(HStringReference(capped.c_str()).Get(),
                                    HStringReference(kVoiceGroup).Get(),
                                    HStringReference(aumid.c_str()).Get());
}

void clear(const std::wstring& aumid, unsigned groups,
           std::chrono::milliseconds wait)
{
  if (groups & Messages) {
    std::lock_guard guard(g_lock);
    g_kept.clear();
  }
  if (toastsOff()) {
    if (groups & Messages)
      std::fprintf(stderr, "[toast] messages clear group (off)\n");
    if (groups & VoiceJoins)
      std::fprintf(stderr, "[toast] voice-join clear group (off)\n");
    return;
  }
  // On a thread of its own, so the caller can stop waiting.
  std::packaged_task<void()> task([aumid, groups] {
    if (FAILED(RoInitialize(RO_INIT_MULTITHREADED)))
      return;
    removeGroups(aumid, groups);
    RoUninitialize();
  });
  const std::future<void> done = task.get_future();
  std::thread(std::move(task)).detach();
  if (wait.count() > 0 && done.wait_for(wait) != std::future_status::ready)
    std::fprintf(stderr, "[toast] clear: Windows did not answer in time\n");
}

void shutdown()
{
  std::lock_guard guard(g_lock);
  g_kept.clear();
}

} // namespace toast
