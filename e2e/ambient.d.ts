declare module "ffmpeg-static" {
  const ffmpegStaticPath: string | null;
  export default ffmpegStaticPath;
}

declare module "ffprobe-static" {
  const ffprobeStaticInfo: { path: string };
  export default ffprobeStaticInfo;
}
