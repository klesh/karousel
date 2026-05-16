class DesktopManager {
    private readonly desktops: Map<string, Desktop>; // key is activityId|desktopId|outputKey
    private selectedScreen: Output;
    private kwinActivities: Set<string>;
    private kwinDesktops: Set<KwinDesktop>;

    constructor(
        private readonly pinManager: PinManager,
        private readonly config: Desktop.Config,
        private readonly layoutConfig: LayoutConfig,
        private readonly focusPasser: FocusPassing.Passer,
        private readonly desktopFilter: DesktopFilter,
    ) {
        this.pinManager = pinManager;
        this.config = config;
        this.layoutConfig = layoutConfig;
        this.desktops = new Map();
        this.selectedScreen = Workspace.activeScreen;
        this.kwinActivities = new Set(Workspace.activities);
        this.kwinDesktops = new Set(Workspace.desktops);
    }

    public getDesktop(activity: string, kwinDesktop: KwinDesktop, output: Output = this.selectedScreen) {
        if (!this.desktopFilter.shouldWorkOnDesktop(kwinDesktop)) {
            return undefined;
        }
        const desktopKey = DesktopManager.getDesktopKey(activity, kwinDesktop, output);
        const desktop = this.desktops.get(desktopKey);
        if (desktop !== undefined) {
            return desktop;
        } else {
            return this.addDesktop(activity, kwinDesktop, output, desktopKey);
        }
    }

    public getCurrentDesktop() {
        return this.getDesktop(Workspace.currentActivity, Workspace.currentDesktop);
    }

    public getDesktopInCurrentActivity(kwinDesktop: KwinDesktop) {
        return this.getDesktop(Workspace.currentActivity, kwinDesktop);
    }

    public getDesktopForClient(kwinClient: KwinClient) {
        if (kwinClient.activities.length !== 1 || kwinClient.desktops.length !== 1) {
            return undefined;
        }
        return this.getDesktop(kwinClient.activities[0], kwinClient.desktops[0], kwinClient.pinnedOutput || kwinClient.output);
    }

    private addDesktop(activity: string, kwinDesktop: KwinDesktop, output: Output, desktopKey: string) {
        const desktop = new Desktop(
            kwinDesktop,
            this.pinManager,
            this.config,
            output,
            desktopKey,
            this.layoutConfig,
            this.focusPasser,
        );
        this.desktops.set(desktopKey, desktop);
        return desktop;
    }

    private static getDesktopKey(activity: string, kwinDesktop: KwinDesktop, output: Output) {
        return activity + "|" + kwinDesktop.id + "|" + DesktopManager.getOutputKey(output);
    }

    private static getOutputKey(output: Output): string {
        const geometry = output.geometry;
        return [
            output.manufacturer,
            output.model,
            output.name,
        ].join("-");
    }

    private static getDesktopKeyPrefix(activity: string, kwinDesktop: KwinDesktop) {
        return activity + "|" + kwinDesktop.id + "|";
    }

    public updateScreens() {
        log("updateScreens");
        const availableOutputs = new Map<string, Output>();
        for (const screen of Workspace.screens) {
            availableOutputs.set(DesktopManager.getOutputKey(screen), screen);
        }
        const invalidDesktops: Desktop[] = [];

        // deal with sleep/resume
        for (const desktop of this.getAllDesktops()) {
            let found = false;
            for (const [outputKey, output] of availableOutputs) {
                if (desktop.desktopKey.endsWith(outputKey)) {
                    desktop.updateOutput(output);
                    found = true;
                    if (desktop.boarded) {
                        desktop.unboard();
                    }
                    break;
                }
            }
            if (found) {
                log("updated output instance for desktop ", desktop.desktopKey);
            } else {
                log("invalid desktop", desktop.desktopKey);
                invalidDesktops.push(desktop);
            }
        }

        if (invalidDesktops.length === 0 || availableOutputs.size === 0) {
            return;
        }

        const selectedOutputKey = DesktopManager.getOutputKey(this.selectedScreen);
        const fallbackOutput = availableOutputs.values().next().value as Output;
        const targetOutput = availableOutputs.get(selectedOutputKey) ?? fallbackOutput;

        // merge desktops with invalid output to their respected desktop of the selected output
        for (const invalidDesktop of invalidDesktops) {
            const [activity, kwinDesktopId] = invalidDesktop.desktopKey.split("|", 3);
            const kwinDesktop = invalidDesktop.kwinDesktop;
            if (kwinDesktop.id !== kwinDesktopId) {
                log("desktop key mismatch while merging invalid output desktop", invalidDesktop.desktopKey);
            }

            const targetDesktop = this.getDesktop(activity, kwinDesktop, targetOutput);
            if (targetDesktop === undefined || targetDesktop === invalidDesktop) {
                continue;
            }

            log("merging invalid output desktop", invalidDesktop.desktopKey, "->", targetDesktop.desktopKey);
            invalidDesktop.board(targetDesktop);
        }
    }

    public updateActivities() {
        const newActivities = new Set(Workspace.activities);
        for (const activity of this.kwinActivities) {
            if (!newActivities.has(activity)) {
                this.removeActivity(activity);
            }
        }
        this.kwinActivities = newActivities;
    }

    public updateDesktops() {
        const newDesktops = new Set(Workspace.desktops);
        for (const desktop of this.kwinDesktops) {
            if (!newDesktops.has(desktop)) {
                this.removeKwinDesktop(desktop);
            }
        }
        this.kwinDesktops = newDesktops;
    }

    public selectScreen(screen: Output) {
        this.selectedScreen = screen;
    }

    private removeActivity(activity: string) {
        for (const kwinDesktop of this.kwinDesktops) {
            this.destroyDesktop(activity, kwinDesktop);
        }
    }

    private removeKwinDesktop(kwinDesktop: KwinDesktop) {
        for (const activity of this.kwinActivities) {
            this.destroyDesktop(activity, kwinDesktop);
        }
    }

    private destroyDesktop(activity: string, kwinDesktop: KwinDesktop) {
        const desktopKeyPrefix = DesktopManager.getDesktopKeyPrefix(activity, kwinDesktop);
        for (const [desktopKey, desktop] of this.desktops) {
            if (desktopKey.startsWith(desktopKeyPrefix)) {
                desktop.destroy();
                this.desktops.delete(desktopKey);
            }
        }
    }

    public destroy() {
        for (const desktop of this.desktops.values()) {
            desktop.destroy();
        }
    }

    public *getAllDesktops() {
        for (const desktop of this.desktops.values()) {
            yield desktop;
        }
    }

    public getDesktopsForClient(kwinClient: KwinClient) {
        const desktops = this.getDesktops(kwinClient.activities, kwinClient.desktops); // workaround for QTBUG-109880
        return desktops;
    }

    // empty array means all
    public *getDesktops(activities: string[], kwinDesktops: KwinDesktop[]) {
        const matchedActivities = activities.length > 0 ? activities : this.kwinActivities.keys();
        const matchedDesktops = kwinDesktops.length > 0 ? kwinDesktops : this.kwinDesktops.keys();
        for (const matchedActivity of matchedActivities) {
            for (const matchedDesktop of matchedDesktops) {
                const desktopKeyPrefix = DesktopManager.getDesktopKeyPrefix(matchedActivity, matchedDesktop);
                for (const [desktopKey, desktop] of this.desktops) {
                    if (desktopKey.startsWith(desktopKeyPrefix)) {
                        yield desktop;
                    }
                }
            }
        }
    }
}
