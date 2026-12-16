#import "RefractImagePasteBinding.h"

#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <objc/runtime.h>

static char bindingKey;
static char hooksInstalledKey;

@interface RefractImagePasteBinding () <UITextPasteDelegate>
@property (nonatomic, weak) UITextView *textView;
@property (nonatomic, strong, nullable) UIPasteConfiguration *originalConfiguration;
@property (nonatomic, weak, nullable) id<UITextPasteDelegate> originalPasteDelegate;
@property (nonatomic, copy) void (^handler)(NSDictionary<NSString *, id> *);
@property (nonatomic) NSInteger reactTag;
@property (nonatomic) BOOL active;
- (BOOL)pasteImagesFromProviders:(NSArray<NSItemProvider *> *)providers;
- (void)saveImageData:(nullable NSData *)data
           extension:(NSString *)extension
            mimeType:(NSString *)mimeType
               error:(nullable NSError *)error;
@end

// Keep React Native's original input/ref/selection behavior. Only registered
// instances take the image branch; every other action calls its original IMP.
// This also works with Expo's precompiled React Native frameworks.
static void paste(id view, SEL selector, id sender, IMP original)
{
  RefractImagePasteBinding *binding = objc_getAssociatedObject(view, &bindingKey);
  // Actual clipboard contents are accessed only inside a user initiated paste.
  if (binding.active && [binding pasteImagesFromProviders:UIPasteboard.generalPasteboard.itemProviders]) return;
  ((void (*)(id, SEL, id))original)(view, selector, sender);
}

static BOOL canPerformAction(id view, SEL selector, SEL action, id sender, IMP original)
{
  RefractImagePasteBinding *binding = objc_getAssociatedObject(view, &bindingKey);
  if (binding.active && action == @selector(paste:) && binding.textView.editable &&
      UIPasteboard.generalPasteboard.hasImages) {
    // hasImages is metadata, so displaying the system menu never reads bytes.
    return YES;
  }
  return ((BOOL (*)(id, SEL, SEL, id))original)(view, selector, action, sender);
}

static void pasteItemProviders(id view, SEL selector, NSArray<NSItemProvider *> *providers, IMP original)
{
  RefractImagePasteBinding *binding = objc_getAssociatedObject(view, &bindingKey);
  if (binding.active && [binding pasteImagesFromProviders:providers]) return;
  ((void (*)(id, SEL, id))original)(view, selector, providers);
}

static BOOL canPasteItemProviders(id view, SEL selector, NSArray<NSItemProvider *> *providers, IMP original)
{
  RefractImagePasteBinding *binding = objc_getAssociatedObject(view, &bindingKey);
  if (binding.active && binding.textView.editable) {
    for (NSItemProvider *provider in providers) {
      if ([provider hasItemConformingToTypeIdentifier:UTTypeImage.identifier]) return YES;
    }
  }
  return ((BOOL (*)(id, SEL, id))original)(view, selector, providers);
}

static BOOL installHooks(Class cls)
{
  if (objc_getAssociatedObject(cls, &hooksInstalledKey)) return YES;
  NSArray<NSString *> *selectors = @[
    NSStringFromSelector(@selector(paste:)),
    NSStringFromSelector(@selector(canPerformAction:withSender:)),
    NSStringFromSelector(@selector(pasteItemProviders:)),
    NSStringFromSelector(@selector(canPasteItemProviders:)),
  ];
  // An upstream UIKit/native input change must disable this optional feature,
  // rather than install a partial hook or call a missing implementation.
  for (NSString *name in selectors) {
    Method method = class_getInstanceMethod(cls, NSSelectorFromString(name));
    if (!method || !method_getImplementation(method)) return NO;
  }
  for (NSUInteger index = 0; index < selectors.count; index++) {
    SEL selector = NSSelectorFromString(selectors[index]);
    Method method = class_getInstanceMethod(cls, selector);
    IMP original = method_getImplementation(method);
    IMP hook = NULL;
    // Capture this class's implementation in its replacement. Looking it up
    // from the receiver's dynamic class would recurse when an override calls
    // super and both classes have registered text views.
    switch (index) {
      case 0:
        hook = imp_implementationWithBlock(^(id view, id sender) {
          paste(view, selector, sender, original);
        });
        break;
      case 1:
        hook = imp_implementationWithBlock(^BOOL(id view, SEL action, id sender) {
          return canPerformAction(view, selector, action, sender, original);
        });
        break;
      case 2:
        hook = imp_implementationWithBlock(^(id view, NSArray<NSItemProvider *> *providers) {
          pasteItemProviders(view, selector, providers, original);
        });
        break;
      case 3:
        hook = imp_implementationWithBlock(^BOOL(id view, NSArray<NSItemProvider *> *providers) {
          return canPasteItemProviders(view, selector, providers, original);
        });
        break;
    }
    class_replaceMethod(cls, selector, hook, method_getTypeEncoding(method));
  }
  objc_setAssociatedObject(cls, &hooksInstalledKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return YES;
}

static UITextView *findTextView(UIView *view)
{
  if ([view isKindOfClass:UITextView.class]) return (UITextView *)view;
  for (UIView *child in view.subviews) {
    UITextView *found = findTextView(child);
    if (found) return found;
  }
  return nil;
}

@implementation RefractImagePasteBinding

+ (instancetype)bindToView:(UIView *)view
                 reactTag:(NSInteger)reactTag
                  handler:(void (^)(NSDictionary<NSString *, id> *))handler
{
  NSAssert(NSThread.isMainThread, @"Native image paste bindings must be changed on the main thread");
  UITextView *textView = findTextView(view);
  if (!textView) return nil;
  RefractImagePasteBinding *previous = objc_getAssociatedObject(textView, &bindingKey);
  [previous invalidate];
  if (!installHooks(object_getClass(textView))) return nil;
  RefractImagePasteBinding *binding = [RefractImagePasteBinding new];
  binding.textView = textView;
  binding.reactTag = reactTag;
  binding.handler = handler;
  binding.active = YES;
  binding.originalConfiguration = textView.pasteConfiguration;
  binding.originalPasteDelegate = textView.pasteDelegate;
  NSMutableArray *types = [textView.pasteConfiguration.acceptableTypeIdentifiers mutableCopy] ?: [NSMutableArray new];
  for (NSString *type in @[ UTTypePlainText.identifier, UTTypeURL.identifier, UTTypeImage.identifier ]) {
    if (![types containsObject:type]) [types addObject:type];
  }
  textView.pasteConfiguration = [[UIPasteConfiguration alloc] initWithAcceptableTypeIdentifiers:types];
  if (!textView.pasteDelegate) textView.pasteDelegate = binding;
  objc_setAssociatedObject(textView, &bindingKey, binding, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return binding;
}

- (void)invalidate
{
  NSAssert(NSThread.isMainThread, @"Native image paste bindings must be changed on the main thread");
  self.active = NO;
  if (objc_getAssociatedObject(self.textView, &bindingKey) == self) {
    self.textView.pasteConfiguration = self.originalConfiguration;
    if (self.textView.pasteDelegate == self) self.textView.pasteDelegate = self.originalPasteDelegate;
    objc_setAssociatedObject(self.textView, &bindingKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
}

- (void)textPasteConfigurationSupporting:(id<UITextPasteConfigurationSupporting>)supporting
                     transformPasteItem:(id<UITextPasteItem>)item
{
  // Keyboard suggestions can enter the text-paste pipeline directly instead of
  // calling paste:. Images become attachments without modifying the draft.
  if ([self pasteImagesFromProviders:@[ item.itemProvider ]]) [item setNoResult];
  else [item setDefaultResult];
}

- (BOOL)pasteImagesFromProviders:(NSArray<NSItemProvider *> *)providers
{
  if (!self.active || !self.textView.editable) return NO;
  BOOL handled = NO;
  NSUInteger imageCount = 0;
  for (NSItemProvider *provider in providers) {
    if (![provider hasItemConformingToTypeIdentifier:UTTypeImage.identifier]) continue;
    handled = YES;
    if (imageCount++ >= 10) continue;
    // Preserve image bytes (including GIF animation) and use the same attachment
    // cache and upload validation as picked photos. Never send base64 across JS.
    UTType *imageType = nil;
    for (NSString *identifier in provider.registeredTypeIdentifiers) {
      UTType *type = [UTType typeWithIdentifier:identifier];
      if ([type conformsToType:UTTypeImage] &&
          [@[ @"png", @"jpg", @"jpeg", @"gif", @"webp" ] containsObject:type.preferredFilenameExtension] &&
          type.preferredMIMEType) {
        imageType = type;
        break;
      }
    }
    __weak RefractImagePasteBinding *weakSelf = self;
    if (imageType) {
      [provider loadDataRepresentationForTypeIdentifier:imageType.identifier
                                     completionHandler:^(NSData *data, NSError *error) {
        [weakSelf saveImageData:data extension:imageType.preferredFilenameExtension mimeType:imageType.preferredMIMEType
                         error:error];
      }];
    } else {
      // iPhone photos and screenshots may be offered as HEIC/HEIF or TIFF.
      // Export a compatible image just as the photo picker does.
      [provider loadObjectOfClass:UIImage.class completionHandler:^(id<NSItemProviderReading> image, NSError *error) {
        NSData *data = [image isKindOfClass:UIImage.class] ? UIImagePNGRepresentation((UIImage *)image) : nil;
        [weakSelf saveImageData:data extension:@"png" mimeType:@"image/png" error:error];
      }];
    }
  }
  return handled;
}

- (void)saveImageData:(NSData *)data extension:(NSString *)extension mimeType:(NSString *)mimeType error:(NSError *)error
{
  // Providers complete off the main thread. Check the binding before writing,
  // and again before dispatching, so navigation/sign-out cannot attach late data.
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self.active || !self.textView) return;
    if (!data.length || error) {
      self.handler(@{ @"reactTag": @(self.reactTag), @"error": @"The pasted image couldn't be read. Try copying it again." });
      return;
    }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      NSFileManager *manager = NSFileManager.defaultManager;
      NSURL *cache = [manager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
      NSURL *folder = [cache URLByAppendingPathComponent:@"attachments/pasted" isDirectory:YES];
      NSString *name = [NSString stringWithFormat:@"pasted-%@.%@", NSUUID.UUID.UUIDString, extension];
      NSURL *file = [folder URLByAppendingPathComponent:name];
      NSError *writeError = nil;
      BOOL saved = [manager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:&writeError] &&
          [data writeToURL:file options:NSDataWritingAtomic error:&writeError];
      dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.active || !self.textView) {
          if (saved) [manager removeItemAtURL:file error:nil];
          return;
        }
        if (!saved) {
          self.handler(@{ @"reactTag": @(self.reactTag), @"error": @"The pasted image couldn't be saved. Try again." });
          return;
        }
        self.handler(@{
          @"reactTag": @(self.reactTag),
          @"files": @[ @{ @"uri": file.absoluteString, @"name": name, @"mimeType": mimeType } ],
        });
      });
    });
  });
}

@end
