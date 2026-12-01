import pytest

from app.core.passwords import temporary_password


@pytest.mark.parametrize("length", [8, 12, 32])
def test_has_the_length_and_every_character_class(length):
    for _ in range(50):
        p = temporary_password(length)
        assert len(p) == length
        assert any(c.isupper() for c in p)
        assert any(c.islower() for c in p)
        assert any(c.isdigit() for c in p)
        assert any(c in "@#$%" for c in p)


def test_avoids_look_alike_characters():
    sample = "".join(temporary_password(64) for _ in range(50))
    assert not set(sample) & set("0O1lI")


def test_rejects_a_length_too_short_for_every_class():
    with pytest.raises(ValueError):
        temporary_password(3)


@pytest.mark.parametrize("length", [6, 8, 12])
def test_numeric_is_digits_only_and_never_trivial(length):
    for _ in range(200):
        p = temporary_password(length, numeric=True)
        assert len(p) == length and p.isdigit()
        assert len(set(p)) > 1
        assert p not in "0123456789012345" and p not in "9876543210987654"


def test_customer_logins_get_a_numeric_password_by_default(settings):
    assert settings.customer_password_numeric is True
