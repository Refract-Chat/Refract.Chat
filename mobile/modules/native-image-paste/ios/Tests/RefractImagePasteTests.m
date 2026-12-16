#import <XCTest/XCTest.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "RefractImagePasteBinding.h"

@interface RefractPasteTestInput : UITextView
@property (nonatomic) NSUInteger textPasteCount;
@property (nonatomic) NSUInteger providerPasteCount;
@end

@implementation RefractPasteTestInput
- (void)paste:(id)sender { self.textPasteCount++; }
- (void)pasteItemProviders:(NSArray<NSItemProvider *> *)providers { self.providerPasteCount++; }
- (BOOL)canPasteItemProviders:(NSArray<NSItemProvider *> *)providers { return NO; }
@end

@interface RefractPasteTestChildInput : RefractPasteTestInput
@property (nonatomic) NSUInteger childTextPasteCount;
@property (nonatomic) NSUInteger childProviderPasteCount;
@end

@implementation RefractPasteTestChildInput
- (void)paste:(id)sender
{
  self.childTextPasteCount++;
  [super paste:sender];
}
- (void)pasteItemProviders:(NSArray<NSItemProvider *> *)providers
{
  self.childProviderPasteCount++;
  [super pasteItemProviders:providers];
}
@end

@interface RefractImagePasteTests : XCTestCase
@end

@implementation RefractImagePasteTests

- (NSItemProvider *)imageProvider
{
  // The provider is allowed to carry the original encoded image bytes unchanged.
  NSData *bytes = [@"encoded image" dataUsingEncoding:NSUTF8StringEncoding];
  return [[NSItemProvider alloc] initWithItem:bytes typeIdentifier:UTTypePNG.identifier];
}

- (void)testImagePasteUsesAttachmentCacheAndLeavesTextSelectionUntouched
{
  RefractPasteTestInput *input = [RefractPasteTestInput new];
  input.text = @"existing draft";
  input.selectedRange = NSMakeRange(3, 5);
  UIView *container = [UIView new];
  [container addSubview:input];
  XCTestExpectation *received = [self expectationWithDescription:@"image attachment"];
  RefractImagePasteBinding *binding = [RefractImagePasteBinding bindToView:container reactTag:42 handler:^(NSDictionary *event) {
    XCTAssertEqualObjects(event[@"reactTag"], @42);
    NSDictionary *file = [event[@"files"] firstObject];
    XCTAssertEqualObjects(file[@"mimeType"], @"image/png");
    NSURL *url = [NSURL URLWithString:file[@"uri"]];
    XCTAssertTrue([url.path containsString:@"/attachments/pasted/"]);
    XCTAssertEqualObjects([NSData dataWithContentsOfURL:url], [@"encoded image" dataUsingEncoding:NSUTF8StringEncoding]);
    [NSFileManager.defaultManager removeItemAtURL:url error:nil];
    [received fulfill];
  }];
  XCTAssertTrue([input canPasteItemProviders:@[ self.imageProvider ]]);
  [input pasteItemProviders:@[ self.imageProvider ]];
  [self waitForExpectations:@[ received ] timeout:3];
  XCTAssertEqualObjects(input.text, @"existing draft");
  XCTAssertTrue(NSEqualRanges(input.selectedRange, NSMakeRange(3, 5)));
  XCTAssertEqual(input.providerPasteCount, 0);
  [binding invalidate];
}

- (void)testTextProvidersUseOriginalNativePasteAndUnregisteredFieldsStayUnchanged
{
  RefractPasteTestInput *composer = [RefractPasteTestInput new];
  RefractPasteTestInput *otherInput = [RefractPasteTestInput new];
  RefractImagePasteBinding *binding = [RefractImagePasteBinding bindToView:composer reactTag:7 handler:^(NSDictionary *event) {
    XCTFail(@"Text must stay in the native input path");
  }];
  NSItemProvider *text = [[NSItemProvider alloc] initWithObject:@"pasted text"];
  [composer pasteItemProviders:@[ text ]];
  [otherInput pasteItemProviders:@[ self.imageProvider ]];
  XCTAssertEqual(composer.providerPasteCount, 1);
  XCTAssertEqual(otherInput.providerPasteCount, 1);
  XCTAssertFalse([otherInput canPasteItemProviders:@[ self.imageProvider ]]);
  [binding invalidate];
}

- (void)testSystemPasteAcceptsClipboardImagesWithoutReplacingTheDraft
{
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(1, 1)];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
    [UIColor.redColor setFill];
    CGContextFillRect(context.CGContext, CGRectMake(0, 0, 1, 1));
  }];
  UIPasteboard.generalPasteboard.image = image;
  RefractPasteTestInput *input = [RefractPasteTestInput new];
  input.text = @"draft";
  XCTestExpectation *received = [self expectationWithDescription:@"system image paste"];
  RefractImagePasteBinding *binding = [RefractImagePasteBinding bindToView:input reactTag:31 handler:^(NSDictionary *event) {
    NSDictionary *file = [event[@"files"] firstObject];
    NSURL *url = [NSURL URLWithString:file[@"uri"]];
    XCTAssertNotNil([UIImage imageWithContentsOfFile:url.path]);
    [NSFileManager.defaultManager removeItemAtURL:url error:nil];
    [received fulfill];
  }];
  XCTAssertTrue([input canPerformAction:@selector(paste:) withSender:nil]);
  [input paste:nil];
  [self waitForExpectations:@[ received ] timeout:3];
  XCTAssertEqualObjects(input.text, @"draft");
  XCTAssertEqual(input.textPasteCount, 0);
  [binding invalidate];
  UIPasteboard.generalPasteboard.items = @[];
}

- (void)testUnbindingRestoresTheOriginalConfigurationAndImagePasteHandler
{
  RefractPasteTestInput *input = [RefractPasteTestInput new];
  UIPasteConfiguration *original = [[UIPasteConfiguration alloc] initWithAcceptableTypeIdentifiers:@[ UTTypePlainText.identifier ]];
  input.pasteConfiguration = original;
  RefractImagePasteBinding *binding = [RefractImagePasteBinding bindToView:input reactTag:1 handler:^(NSDictionary *event) {
    XCTFail(@"An inactive composer must not receive images");
  }];
  XCTAssertTrue([input.pasteConfiguration.acceptableTypeIdentifiers containsObject:UTTypeImage.identifier]);
  XCTAssertEqual((id)input.pasteDelegate, binding);
  [binding invalidate];
  [binding invalidate];
  XCTAssertEqual(input.pasteConfiguration, original);
  XCTAssertNil(input.pasteDelegate);
  XCTAssertFalse([input canPasteItemProviders:@[ self.imageProvider ]]);
  [input pasteItemProviders:@[ self.imageProvider ]];
  XCTAssertEqual(input.providerPasteCount, 1);
}

- (void)testProviderCompletingAfterUnbindCannotDeliverIntoAnotherConversation
{
  RefractPasteTestInput *input = [RefractPasteTestInput new];
  NSItemProvider *provider = [NSItemProvider new];
  XCTestExpectation *loading = [self expectationWithDescription:@"provider started"];
  __block void (^complete)(NSData *, NSError *);
  [provider registerDataRepresentationForTypeIdentifier:UTTypePNG.identifier
                                            visibility:NSItemProviderRepresentationVisibilityAll
                                           loadHandler:^NSProgress *(void (^completion)(NSData *, NSError *)) {
    complete = completion;
    [loading fulfill];
    return nil;
  }];
  XCTestExpectation *unexpected = [self expectationWithDescription:@"late paste must be discarded"];
  unexpected.inverted = YES;
  RefractImagePasteBinding *binding = [RefractImagePasteBinding bindToView:input reactTag:9 handler:^(NSDictionary *event) {
    [unexpected fulfill];
  }];
  [input pasteItemProviders:@[ provider ]];
  [self waitForExpectations:@[ loading ] timeout:3];
  [binding invalidate];
  complete([@"image" dataUsingEncoding:NSUTF8StringEncoding], nil);
  [self waitForExpectations:@[ unexpected ] timeout:0.2];
}

- (void)testHookedSubclassCallingHookedSuperclassUsesEachOriginalOnce
{
  RefractPasteTestInput *parent = [RefractPasteTestInput new];
  RefractPasteTestChildInput *child = [RefractPasteTestChildInput new];
  void (^unexpectedPaste)(NSDictionary *) = ^(NSDictionary *event) {
    XCTFail(@"Text providers must remain in the native input path");
  };
  RefractImagePasteBinding *parentBinding = [RefractImagePasteBinding bindToView:parent reactTag:101 handler:unexpectedPaste];
  RefractImagePasteBinding *childBinding = [RefractImagePasteBinding bindToView:child reactTag:102 handler:unexpectedPaste];
  UIPasteboard.generalPasteboard.string = @"text";
  NSItemProvider *text = [[NSItemProvider alloc] initWithObject:@"text"];
  [child paste:nil];
  [child pasteItemProviders:@[ text ]];
  XCTAssertEqual(child.childTextPasteCount, 1);
  XCTAssertEqual(child.textPasteCount, 1);
  XCTAssertEqual(child.childProviderPasteCount, 1);
  XCTAssertEqual(child.providerPasteCount, 1);
  XCTAssertFalse([child canPasteItemProviders:@[ text ]]);
  [parentBinding invalidate];
  [childBinding invalidate];
  [child paste:nil];
  [child pasteItemProviders:@[ text ]];
  XCTAssertEqual(child.childTextPasteCount, 2);
  XCTAssertEqual(child.textPasteCount, 2);
  XCTAssertEqual(child.childProviderPasteCount, 2);
  XCTAssertEqual(child.providerPasteCount, 2);
  UIPasteboard.generalPasteboard.items = @[];
}

@end
