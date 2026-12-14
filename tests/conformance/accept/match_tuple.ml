let f a b = match a, b with
  | 0, _ -> "left zero"
  | _, 0 -> "right zero"
  | _ -> "none"
let () = print_endline (f 0 1); print_endline (f 1 0); print_endline (f 1 1)
let fizzbuzz n = match n mod 3, n mod 5 with
  | 0, 0 -> "FizzBuzz"
  | 0, _ -> "Fizz"
  | _, 0 -> "Buzz"
  | _ -> string_of_int n
let () = print_endline (String.concat " " (List.map fizzbuzz [1; 3; 5; 15]))
let classify (x, y) = match (x > 0, y > 0) with
  | (true, true) -> 1 | (false, true) -> 2 | (false, false) -> 3 | (true, false) -> 4
let () = print_int (classify (1, -1)); print_newline ()
