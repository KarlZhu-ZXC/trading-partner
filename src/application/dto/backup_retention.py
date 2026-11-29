"""Owner-selected filesystem backup retention policy."""

from dataclasses import dataclass
from zoneinfo import ZoneInfo

from domain.common.errors import DataContractError


@dataclass(frozen=True)
class BackupRetentionPolicy:
    recent: int = 3
    daily: int = 7
    weekly: int = 4
    monthly: int = 3
    grace_hours: int = 1
    staging_days: int = 3
    web_recent: int = 2
    timezone: str = "Asia/Shanghai"

    def __post_init__(self) -> None:
        for value in (
            self.recent, self.daily, self.weekly, self.monthly,
            self.grace_hours, self.staging_days, self.web_recent,
        ):
            if type(value) is not int or not 1 <= value <= 3650:
                raise DataContractError("backup retention values must be in [1,3650]")
        ZoneInfo(self.timezone)
