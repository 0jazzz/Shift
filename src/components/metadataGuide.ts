const sections = {
    privacy: ['Location & identifiers', 'Coordinates can reveal where a file was made. Serial numbers can link files to the same device. Review these before sharing.'],
    description: ['Title, credits & notes', 'Information people add to describe, organize or credit a file. Different apps can store the same detail under different names.'],
    camera: ['Camera & capture settings', 'EXIF is information recorded by a camera or phone, such as the lens, exposure and time of capture.'],
    color: ['Color & display', 'An ICC profile tells apps how to display colors. Its header describes the profile itself. Leave these values as they are unless you’re managing color.'],
    media: ['Playback & encoding', 'How audio and video are stored and played. Editing a label does not convert the media.'],
    file: ['File & system details', 'Facts about the file, its location and how it was read. Read-only values are shown for reference.'],
    other: ['Other embedded details', 'Fields specific to the format or the app that created the file. Keep unfamiliar values unchanged unless you know what the receiving app expects.'],
}

const hints: Record<string, string> = {
    profileversion: 'The version of the ICC standard used to write this profile, not the version of your image.',
    profileclass: 'What the profile describes, such as a monitor, printer or color space.',
    profiledescription: 'The name you may see in a color profile menu, such as sRGB.',
    profileconnectionspace: 'A shared color language used to translate between devices.',
    colorspacedata: 'How this profile represents colors, for example RGB for red, green and blue.',
    renderingintent: 'How to handle colors the destination cannot reproduce exactly.',
    connectionspaceilluminant: 'The reference light used to compare colors across devices.',
    mediawhitepoint: 'The color treated as white for this medium.',
    profilecmmtype: 'The color management software preferred by this profile.',
    profilesignature: 'A marker that identifies the data as an ICC profile. It is not a personal signature.',
    primaryplatform: 'The computer platform the profile was originally made for.',
    cmmflags: 'Instructions about whether the profile is embedded or can be used separately.',
    devicemanufacturer: 'The maker of the device described by the color profile.',
    devicemodel: 'The device the profile describes, not necessarily the camera that took the photo.',
    deviceattributes: 'Properties such as whether the surface is glossy or matte.',
    profileid: 'An identifier for the color profile, not the person who created the image.',
    filetype: 'The format detected from the file contents, which can differ from its extension.',
    filepermissions: 'Which users can read, change or run the file on this system.',
    xresolution: 'Horizontal pixel density for printing. It does not change the number of pixels.',
    yresolution: 'Vertical pixel density for printing. It does not change the number of pixels.',
    resolutionunit: 'The unit used for print density, usually inches or centimeters.',
    profilecreator: 'The software or organization that built the color profile, not necessarily the photographer.',
    profiledatetime: 'When the color profile was created, not when the photo was taken.',
    gpslatitude: 'How far north or south of the equator the location is.',
    gpslongitude: 'How far east or west of the prime meridian the location is.',
    gpsaltitude: 'The recorded height relative to sea level.',
    datetimeoriginal: 'When the original photo was taken. This can differ from the file’s last modification time.',
    orientation: 'Tells viewers how to rotate or flip the image for display.',
    iso: 'The camera sensitivity setting. Higher values can help in low light but may add grain.',
    fnumber: 'Lens aperture. Smaller numbers mean a wider opening and often a blurrier background.',
    exposuretime: 'How long the camera collected light. Longer times can blur moving subjects.',
    focallength: 'A lens measurement in millimeters. On the same camera, longer lenses show a narrower view.',
    mimetype: 'The format label apps use to identify content, such as image/jpeg.',
    samplerate: 'How many audio samples are recorded each second.',
    bitrate: 'How much data the media uses per second.',
    encoder: 'The software or hardware that encoded the media.',
    producer: 'The tool that generated the final document.',
    keywords: 'Search terms that help photo libraries and document managers find this file.',
    copyright: 'A notice identifying the rights holder. Changing it does not transfer ownership.',
}

export function describeTag(group: string, name: string) {
    const id = name.toLowerCase().replace(/[^a-z0-9]/g, '')
    const raw = group + ':' + name
    const section = /gps|latitude|longitude|serialnumber|location|uniqueid|ownername/i.test(raw) ? 'privacy'
        : /^(icc|profile)|colorspace|whitepoint|gamma/i.test(raw) ? 'color'
        : /^(file|system|exiftool):|:file|sourcefile|mimetype|pagecount/i.test(raw) ? 'file'
        : /title|author|artist|copyright|description|keywords|comment|creator|subject|album|genre|lyrics|composer|^iptc|^xmp/i.test(raw) ? 'description'
        : /^(exif|ifd|maker|nikon|canon)|exposure|lens|focal|aperture|orientation|camera/i.test(raw) ? 'camera'
        : /^(quicktime|track|audio|video|matroska)|codec|duration|bitrate|samplerate|encoder/i.test(raw) ? 'media'
        : 'other'
    const [title, explanation] = sections[section]
    const label = name.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())
    return { section, title, explanation, label, hint: Object.prototype.hasOwnProperty.call(hints, id) ? hints[id] : '' }
}
