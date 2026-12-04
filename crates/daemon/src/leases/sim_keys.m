// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Presses keys on one booted Simulator, as the Simulator app's hardware
// keyboard does, through SimulatorKit's HID client. maxd builds it with
// xcrun clang the first time a lease presses keys, and runs it as
//
//     sim-keys <developer-dir> <udid> <event>...
//
// where each event is d (down) or u (up) and a USB HID keyboard usage in
// hex, such as d2a u2a for Backspace. It loads CoreSimulator and
// SimulatorKit when it runs, so it builds without either, and it exits 0
// once the Simulator has taken every event.

#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <objc/message.h>

// What SimulatorKit makes for one key going down (1) or up (2).
typedef void *(*KeyboardMessage)(uint32_t usage, uint32_t direction);

// How long the Simulator may take to answer one event.
static const int64_t SEND_WAIT = 5 * NSEC_PER_SEC;

// The pause after each event, so the app sees each key in turn.
static const useconds_t GAP = 10 * 1000;

static int fail(NSString *why) {
    fprintf(stderr, "%s\n", why.UTF8String);
    return 1;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 4) {
            return fail(@"usage: sim-keys <developer-dir> <udid> <event>...");
        }
        NSString *developer = @(argv[1]);
        NSUUID *udid = [[NSUUID alloc] initWithUUIDString:@(argv[2])];
        if (udid == nil) {
            return fail(@"That isn't a Simulator's UDID.");
        }
        int count = argc - 3;
        uint32_t *usages = calloc(count, sizeof *usages);
        uint32_t *directions = calloc(count, sizeof *directions);
        for (int i = 0; i < count; i++) {
            const char *event = argv[i + 3];
            char *end = NULL;
            unsigned long usage = strtoul(event + 1, &end, 16);
            if ((event[0] != 'd' && event[0] != 'u') || event[1] == '\0' || *end != '\0' ||
                usage == 0 || usage > 0xff) {
                return fail([NSString stringWithFormat:@"%s isn't a key event.", event]);
            }
            usages[i] = (uint32_t)usage;
            directions[i] = event[0] == 'd' ? 1 : 2;
        }

        if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
                    RTLD_NOW)) {
            return fail([NSString stringWithFormat:@"CoreSimulator didn't load: %s", dlerror()]);
        }
        NSString *kitPath = [developer
            stringByAppendingPathComponent:
                @"Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"];
        void *kit = dlopen(kitPath.fileSystemRepresentation, RTLD_NOW);
        if (!kit) {
            return fail([NSString stringWithFormat:@"SimulatorKit didn't load: %s", dlerror()]);
        }
        KeyboardMessage keyboard = (KeyboardMessage)dlsym(kit, "IndigoHIDMessageForKeyboardArbitrary");
        Class contextClass = NSClassFromString(@"SimServiceContext");
        Class clientClass = NSClassFromString(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient");
        if (!keyboard || !contextClass || !clientClass) {
            return fail(@"This Xcode's SimulatorKit can't press keys.");
        }

        NSError *error = nil;
        id context = ((id(*)(id, SEL, NSString *, NSError **))objc_msgSend)(
            contextClass, @selector(sharedServiceContextForDeveloperDir:error:), developer, &error);
        id set = context ? ((id(*)(id, SEL, NSError **))objc_msgSend)(
                               context, @selector(defaultDeviceSetWithError:), &error)
                         : nil;
        if (!set) {
            return fail([NSString stringWithFormat:@"CoreSimulator didn't answer: %@",
                                                   error.localizedDescription]);
        }
        NSDictionary *devices = [set valueForKey:@"devicesByUDID"];
        id device = devices[udid];
        if (!device) {
            return fail(@"There's no Simulator with that UDID.");
        }
        NSString *state = [device valueForKey:@"stateString"];
        if (![state isEqualToString:@"Booted"]) {
            return fail([NSString stringWithFormat:@"The Simulator is %@, not booted.", state]);
        }
        id client = ((id(*)(id, SEL, id, NSError **))objc_msgSend)(
            [clientClass alloc], @selector(initWithDevice:error:), device, &error);
        if (!client) {
            return fail([NSString stringWithFormat:@"The Simulator's keyboard didn't connect: %@",
                                                   error.localizedDescription]);
        }

        dispatch_queue_t queue = dispatch_queue_create("sim-keys", DISPATCH_QUEUE_SERIAL);
        typedef void (*Send)(id, SEL, void *, BOOL, dispatch_queue_t, void (^)(NSError *));
        for (int i = 0; i < count; i++) {
            void *message = keyboard(usages[i], directions[i]);
            if (!message) {
                return fail(@"SimulatorKit made no key event.");
            }
            dispatch_semaphore_t sent = dispatch_semaphore_create(0);
            __block NSError *refused = nil;
            ((Send)objc_msgSend)(client, @selector(sendWithMessage:freeWhenDone:completionQueue:completion:),
                                 message, YES, queue, ^(NSError *answer) {
                                     refused = answer;
                                     dispatch_semaphore_signal(sent);
                                 });
            if (dispatch_semaphore_wait(sent, dispatch_time(DISPATCH_TIME_NOW, SEND_WAIT)) != 0) {
                return fail(@"The Simulator didn't take a key event in time.");
            }
            if (refused) {
                return fail([NSString stringWithFormat:@"The Simulator refused a key event: %@",
                                                       refused.localizedDescription]);
            }
            usleep(GAP);
        }
        return 0;
    }
}
