#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <stdlib.h>
#import <string.h>

// Vision runs locally. Copy the final UTF-8 string across the FFI boundary
// before draining the pool, and never let Objective-C exceptions cross it.
char *interview_recognize_text(const unsigned char *bytes, size_t length, const char *language) {
    @autoreleasepool {
        @try {
            NSData *image = [NSData dataWithBytes:bytes length:length];
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:image options:@{}];
            VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
            request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
            request.usesLanguageCorrection = YES;

            NSString *hint = [NSString stringWithUTF8String:language];
            if (@available(macOS 13.0, *)) {
                request.automaticallyDetectsLanguage = YES;
            }
            if (hint.length && ![hint isEqualToString:@"auto"]) {
                NSArray<NSString *> *supported = [request supportedRecognitionLanguagesAndReturnError:NULL];
                if ([supported containsObject:hint]) {
                    request.recognitionLanguages = [hint isEqualToString:@"en-US"] ? @[hint] : @[hint, @"en-US"];
                }
            }

            if (![handler performRequests:@[request] error:NULL]) {
                return NULL;
            }
            NSMutableArray<NSString *> *lines = [NSMutableArray array];
            for (VNRecognizedTextObservation *observation in request.results) {
                VNRecognizedText *candidate = [observation topCandidates:1].firstObject;
                if (candidate.string.length) {
                    [lines addObject:candidate.string];
                }
            }
            const char *text = [lines componentsJoinedByString:@"\n"].UTF8String;
            return text ? strdup(text) : NULL;
        } @catch (NSException *exception) {
            return NULL;
        }
    }
}

void interview_release_text(char *text) {
    free(text);
}
