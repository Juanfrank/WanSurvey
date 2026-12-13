-- The questionnaire version a case was given on the device that holds it: set when the case is
-- downloaded and when the device moves a case it has not started to the version in use (on each
-- sync). Read only while the case is on a device (checked_out_device set), to say how many cases
-- still wait on devices with a version that is about to be retired.
ALTER TABLE dbo.cases ADD device_version_id uniqueidentifier NULL;
