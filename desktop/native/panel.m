// Keeps a click on one of our panels from bringing Kitestring forward.
//
// macOS decides that in the window server, from a tag AppKit sets once, while a nonactivating NSPanel is being created.
// Electron's `type: 'panel'` window only starts calling itself a nonactivating panel after that moment, so the tag is
// never set, and on macOS 27 every click activates the app (https://github.com/electron/electron/issues/53889).
// The call that sets the tag is private, so it is looked up first: on a macOS without it nothing happens.
//
// Delete this file, panel.cjs, scripts/build-native.cjs, scripts/before-pack.cjs and its check in scripts/after-sign.cjs once Electron sets the tag itself.
#import <AppKit/AppKit.h>
#import <objc/message.h>

// The few Node-API calls used here. Its C interface is frozen, so building this needs no Node headers.
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_is_buffer(napi_env, napi_value, bool *);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);

static bool SetPreventsActivation(NSView *view) {
  NSWindow *window = view.window;
  SEL setter = NSSelectorFromString(@"_setPreventsActivation:");
  if (!window || ![window respondsToSelector:setter]) return false;
  @try {
    ((void (*)(id, SEL, BOOL))objc_msgSend)(window, setter, YES);
    return true;
  } @catch (NSException *) {
    return false;
  }
}

/** preventActivation(window.getNativeWindowHandle()) -> whether the tag was set. */
static napi_value PreventActivation(napi_env env, napi_callback_info info) {
  size_t count = 1, length = 0;
  napi_value argument = NULL, result = NULL;
  void *bytes = NULL;
  bool isBuffer = false, done = false;
  if (napi_get_cb_info(env, info, &count, &argument, NULL, NULL) == 0 && count == 1 &&
      napi_is_buffer(env, argument, &isBuffer) == 0 && isBuffer &&
      napi_get_buffer_info(env, argument, &bytes, &length) == 0 && length == sizeof(void *) && NSThread.isMainThread) {
    // On the Mac the handle holds a pointer to the window's content view.
    void *view = NULL;
    memcpy(&view, bytes, sizeof(view));
    if (view) done = SetPreventsActivation((__bridge NSView *)view);
  }
  napi_get_boolean(env, done, &result);
  return result;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value function = NULL;
  if (napi_create_function(env, "preventActivation", 17, PreventActivation, NULL, &function) == 0)
    napi_set_named_property(env, exports, "preventActivation", function);
  return exports;
}
