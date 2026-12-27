// Real mouse and keyboard events for the panel click check, posted where hardware events enter the system.
#import <AppKit/AppKit.h>
static void post(CGEventRef event) { CGEventPost(kCGHIDEventTap, event); CFRelease(event); usleep(60000); }
static void key(CGKeyCode code, bool down, bool command) {
  CGEventRef event = CGEventCreateKeyboardEvent(NULL, code, down);
  CGEventSetFlags(event, command ? kCGEventFlagMaskCommand : 0);
  post(event);
}
int main(int argc, char **argv) {
  @autoreleasepool {
    NSString *what = argc > 1 ? @(argv[1]) : @"";
    if ([what isEqual:@"front"]) {
      printf("%s\n", NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier.UTF8String ?: "none");
    } else if ([what isEqual:@"under"] && argc == 4) {
      // The app that owns the topmost visible window at a point.
      CGPoint at = CGPointMake(atof(argv[2]), atof(argv[3]));
      NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
      for (NSDictionary *window in windows) {
        CGRect frame;
        // The Dock keeps an invisible window over the whole screen.
        if (![window[(id)kCGWindowOwnerName] isEqual:@"Dock"] && [window[(id)kCGWindowAlpha] doubleValue] > 0 && CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)window[(id)kCGWindowBounds], &frame) && CGRectContainsPoint(frame, at)) {
          printf("%s\n", [window[(id)kCGWindowOwnerName] UTF8String] ?: "unknown");
          return 0;
        }
      }
      printf("nothing\n");
    } else if ([what isEqual:@"allowed"]) {
      printf("%s\n", CGPreflightPostEventAccess() ? "yes" : "no");
    } else if ([what isEqual:@"click"] && argc == 4) {
      CGPoint at = CGPointMake(atof(argv[2]), atof(argv[3]));
      CGEventType types[] = { kCGEventMouseMoved, kCGEventLeftMouseDown, kCGEventLeftMouseUp };
      for (int i = 0; i < 3; i++) {
        CGEventRef event = CGEventCreateMouseEvent(NULL, types[i], at, kCGMouseButtonLeft);
        CGEventSetFlags(event, 0); // never a Cmd-click, which macOS delivers without activating anything
        post(event);
      }
    } else if ([what isEqual:@"key"] && argc == 4) {
      bool command = atoi(argv[3]) != 0;
      if (command) key(55, true, true);
      key((CGKeyCode)atoi(argv[2]), true, command);
      key((CGKeyCode)atoi(argv[2]), false, command);
      if (command) key(55, false, false); // left down, every later click would be a Cmd-click
    } else if ([what isEqual:@"flags"]) {
      printf("%llu\n", CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState) & kCGEventFlagMaskCommand);
    } else return 2;
  }
  return 0;
}
