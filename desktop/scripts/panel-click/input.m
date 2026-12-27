// Real mouse and keyboard events for the panel click check, posted where hardware events enter the system.
#import <AppKit/AppKit.h>
static void post(CGEventRef event) { CGEventPost(kCGHIDEventTap, event); CFRelease(event); usleep(60000); }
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
      post(CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, at, kCGMouseButtonLeft));
      post(CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDown, at, kCGMouseButtonLeft));
      post(CGEventCreateMouseEvent(NULL, kCGEventLeftMouseUp, at, kCGMouseButtonLeft));
    } else if ([what isEqual:@"key"] && argc == 4) {
      for (int down = 1; down >= 0; down--) {
        CGEventRef event = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)atoi(argv[2]), down);
        CGEventSetFlags(event, atoi(argv[3]) ? kCGEventFlagMaskCommand : 0);
        post(event);
      }
    } else return 2;
  }
  return 0;
}
