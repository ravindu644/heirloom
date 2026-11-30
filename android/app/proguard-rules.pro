# R8 reads these on top of proguard-android-optimize.txt. Capacitor ships consumer rules that
# keep every Plugin subclass and its @PluginMethod calls (CountdownPlugin among them); the
# activity, service and receiver are kept by the manifest.

# Readable stack traces from a friend's phone.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
