import { typeTest } from "../../../../../test/helpers/types";
import type { Application as AppBase } from "../../../../runtime/application";

declare const Application: typeof AppBase;

type Entities = import("../../api").HomeAssistantApi["entity"];
declare const entity: Entities;

describe("camera API typing", () => {
    typeTest("takes stream options, the stream URL as a string or a function", () => {
        entity.camera({ id: "door", stream_source: "rtsp://cam", still_image_url: "http://cam/still.jpg" });
        new entity.camera("door", { stream_source: () => undefined }).setState(Buffer.from([]));

        class App extends Application {
            @entity.camera({ id: "door", stream_source: "rtsp://cam.lan:554/main" })
            accessor snapshot: Buffer | undefined;
        }

        // @ts-expect-error not a URL
        entity.camera({ stream_source: 554 });
        // @ts-expect-error removed: `camera` with `stream_source` replaces it
        entity.stream_camera({ id: "door" });
    });
});
