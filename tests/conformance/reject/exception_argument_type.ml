exception E of int
let x = try 0 with E s -> String.length s
