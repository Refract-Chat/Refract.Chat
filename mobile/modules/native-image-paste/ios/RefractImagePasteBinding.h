#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/** Owns image paste only for the explicitly registered native text view. */
@interface RefractImagePasteBinding : NSObject

+ (nullable instancetype)bindToView:(UIView *)view
                         reactTag:(NSInteger)reactTag
                          handler:(void (^)(NSDictionary<NSString *, id> *event))handler
    NS_SWIFT_NAME(bind(to:reactTag:handler:));

- (void)invalidate;

@end

NS_ASSUME_NONNULL_END
